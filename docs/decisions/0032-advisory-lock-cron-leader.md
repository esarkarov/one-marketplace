# 0032: Advisory-lock cron leader

Status: accepted (2026-11-29, learning roadmap item 2.5). Label: adopted for learning. The API runs as a single instance today, so no cron tick ever competes with another instance's tick, and nothing in this ADR fixes an observed failure. The payout correctness argument is stated on its own below and does not depend on this lock.

## Context

The brief is thin: one table row in `docs/research/backend-evolution/04-learning-roadmap.md` (Track 2, "Advisory locks, cron leader election": `pg_try_advisory_lock` around payout, refund and orphan runs; "Redlock is not used (explained in the ADR)") and item 2.5 (size 1, no migration, openapi unchanged, rollback by flag). The roadmap reserved ADR number 0034 for it; 0030 and 0031 were taken by other items out of order, so the next free number, 0032, is used. The implementation follows the repo's existing cron style (node-cron task, per-process in-flight promise, bounded drain at shutdown) and the flag style of `OUTBOX_MODE` and `STRIPE_EVENT_INBOX`.

Background jobs in `services/api` before this change:

| Job                        | File                                                            | Schedule                                           | Money                 | Two instances at once today                                                                                                          | Shutdown                                  |
| -------------------------- | --------------------------------------------------------------- | -------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| `freelancer-payouts`       | `modules/payouts/payouts.cron.ts`                               | `0 * * * *`, 45 min tick budget                    | yes, Stripe transfers | correct (per-row claim, below); wasteful: both scan the same candidates, race claims and split the run's cap and logs                | task destroyed, run drained (bounded 4 s) |
| `refund-reconciliation`    | `modules/contracts/contracts.cron.ts`                           | `*/15 * * * *`                                     | yes in `on` (refunds) | correct in `on` (materialized `SKIP LOCKED` claim with lease, refund idempotency key, ADR 0023); `detect` logs every candidate twice | same                                      |
| `orphan-payment-detection` | `modules/contracts/contracts.cron.ts`                           | `17 * * * *`                                       | reads Stripe only     | correct but wasteful: double Stripe list calls and every `payment.orphan.detected` alert (a counted metric) twice                    | same                                      |
| `stripe-event-retention`   | `modules/stripe-events/stripe-events.cron.ts`                   | `41 * * * *`                                       | no                    | correct (materialized delete batches); wasteful                                                                                      | same                                      |
| outbox relay               | `modules/outbox/outbox.cron.ts`                                 | `setTimeout`, 1 s idle, at once after a full batch | no                    | correct by design and useful: `SKIP LOCKED` claim with lease and guarded result writes (ADR 0029), parallel relays share the backlog | timer cleared, run drained (bounded)      |
| dead-letter monitor        | `infrastructure/events/notification.monitor.ts`                 | `setInterval` 60 s                                 | no                    | correct; read-only `checkQueue`, duplicate warnings only                                                                             | own stop with timeout                     |
| SSE heartbeat              | `modules/notifications/controllers/notifications.controller.ts` | `setInterval` per open stream                      | no                    | per connection, not a job                                                                                                            | cleared when the stream closes            |

`noOverlap` and the in-flight checks prevent overlap inside one process only.

## Options

1. Nothing (status quo): every guard that matters is already in the row claims.
2. Redis lock (`SET NX PX`, or Redlock over several Redis nodes): Redis is a cache and never the source of truth (ADR 0025), it fails open by design, and a lock with a TTL expires under a tick that runs longer than the TTL (the payout tick may run 45 minutes) unless it is renewed, which brings fencing problems. Redlock also needs several independent Redis nodes, which this project does not run. Rejected.
3. A `cron_leases` table with a guarded `UPDATE` and an expiry: needs a migration and the same renewal problem. Rejected (no migration for this item).
4. `pg_try_advisory_xact_lock` inside the tick's transaction: the ticks do not run inside one transaction (payouts and refunds call Stripe outside any transaction by rule, ADR 0005), so this would mean a transaction held open on its own connection for the whole tick. The pool sets `idle_in_transaction_session_timeout` to 60 s, so Postgres would end the session, and the lock, one minute into a 45-minute payout tick; turning the timeout off for that session would let a hung tick keep a transaction open forever. Rejected.
5. `pg_try_advisory_lock` (session level) on a dedicated connection that is never pooled (chosen).

## Decision

1. `database/advisory-lock.ts` holds the SQL: `tryAdvisoryLock(key, { onLost })` opens a new `pg.Client` (not a pool client, `application_name` `onemarketplace-cron-leader`, TCP keepalive after 30 s idle, 5 s `query_timeout` and `statement_timeout` so a stalled lock or unlock statement cannot hang the tick's in-flight promise) and runs `select pg_try_advisory_lock($1::bigint)`. Refused: the connection is closed at once. Obtained: the session's `release()` runs `pg_advisory_unlock` and then always ends the connection; it is idempotent and swallows unlock errors because ending the connection releases the lock anyway. `closeAdvisoryLockSessions()` releases every open session. SQL stays in `database/`, which the repository rule already exempts (`repository-sql.ts`, `isSqlCarveOut`), because this is connection plumbing, not a table owned by a module; `infrastructure/` stays free of SQL.
2. Why a session lock on an unpooled connection cannot leak:
   - Crash or kill: the process dies, the socket closes, the backend exits and Postgres drops its session locks. A silent network partition is different: the client's keepalive only ends the client side. The server backend, and the lock, stay until Postgres notices the dead peer through its own `tcp_keepalives_*` settings (OS default about 2 hours). During that time `on` instances skip the wrapped ticks (logged as `cron.leader.skipped`); this is bounded, not indefinite, and the row claims make the next run safe.
   - Pool reuse: the connection never enters a pool and is always ended after the tick, so a later user can never inherit the lock, even if the unlock is skipped or fails.
   - Connection destroyed mid-tick (`pg_terminate_backend`, network): a terminated backend releases the lock at once (a network loss follows the partition case above); the client's `error` event is handled (an unhandled one would crash the process) and logged as `cron.leader.lock_lost`. The tick is not interrupted. Tick bodies are not changed; see the payout argument for why that is safe.
   - The cost is one extra Postgres connection per running wrapped tick, outside the pool of 10, so the HTTP path loses no pool slot during a 45-minute payout tick. With these schedules that is at most four extra connections at once; the payout one can live as long as the tick (up to its 45-minute budget), the others are short.
   - Requirement: `DATABASE_URL` must be a direct session connection. Behind a transaction-mode pooler (PgBouncer and similar) a session lock sticks to a pooled server backend, the unlock may run on another one, and `on` would skip forever. The project uses local Docker Postgres today (no pooler).
   - `cron.leader.lock_lost` is logged on the client's `error` event; a connection that ends quietly without an error is not reported.
3. `infrastructure/utils/cron-leader.utils.ts` holds the policy: `runAsCronLeader(name, tick, options?)` returns `{ ran: true, value }` or `{ ran: false }` and rethrows the tick's error after releasing the lock. `CRON_JOB_NAMES` lists the four wrapped jobs and the type `CronJobName` keeps callers to that list.
4. Lock key: `cronLockKey(name)` is the first 8 bytes of `sha256("onemarketplace:cron-leader:" + name)` read as a big-endian signed 64-bit integer, the single-`bigint` form of the advisory lock functions. The namespace prefix keeps the keys apart from any future advisory lock user. Changing the prefix, the hash or a job name changes the key, and during a rolling deploy old and new instances would then not exclude each other; `cron-leader.utils.test.ts` pins the payout key and checks that the real job names give distinct keys (a 64-bit collision among four names is about 3 in 10^19).
5. Flag `CRON_LEADER` (`config/env.ts`, `off` | `shadow` | `on`, default `off`):
   - `off`: today's behaviour; no connection is opened.
   - `shadow`: takes the lock if it can and holds it for the tick, so two shadow instances see each other; when it is refused, logs `cron.leader.skipped_would_have` (warn) and still runs the tick. If the lock cannot be checked (connect or query error) it logs `cron.leader.lock_failed` and runs the tick.
   - `on`: skips the tick when the lock is held elsewhere (`cron.leader.skipped`, info) and also when it cannot be checked (`cron.leader.lock_failed`). Skipping is the safe default: every wrapped job is idempotent per tick and the next tick picks the work up.
   - All four names are in `COUNTED_LOG_EVENTS`, along with `cron.leader.lock_lost`.
6. Wrapped: payouts, refund reconciliation, orphan payment detection, Stripe event retention, at the call site in each `*.cron.ts` (`runAsCronLeader("freelancer-payouts", processDuePayouts)` and so on). Schedules, budgets, tick bodies and the order of money operations are unchanged; the per-process overlap guards stay.
7. Not wrapped: the outbox relay (parallel relays are correct and share the backlog by design; a leader would remove that, and a 1 s loop would open a connection every second), the dead-letter monitor (read-only, harmless twice) and the SSE heartbeat (per connection).
8. Shutdown: the existing order is kept (stop crons, drain in-flight runs bounded by `PAYOUT_DRAIN_TIMEOUT_MS`). A tick that finishes inside the drain releases its own lock. A new step, "cron leader locks" (`closeAdvisoryLockSessions`), runs right before `pool.end()` and releases any lock still held by a tick that outlasted the drain, so the lock is never held past the pool. That tick then continues briefly without the lock until the forced exit, exactly as it ran before this change; the row claims below are what make that safe.

## Payout correctness, separately

The payout cron is correct with any number of instances, with or without this lock, for the reasons in ADR 0005, unchanged here:

- Each payout row is claimed by one guarded `UPDATE ... FOR UPDATE SKIP LOCKED`; only the caller that gets the row back may call Stripe.
- The Stripe idempotency key is stored on the row (`payout:<id>:<n>`) and reused for unknown outcomes; a retry after a prior claim lists transfers by `transfer_group` and adopts a match before creating one.
- A stuck `PROCESSING` row is taken over only after 15 minutes, far above the 30 s Stripe timeout.
- `UNIQUE(earning_history_id)` keeps one payout per earning.

The advisory lock is an efficiency and observability layer on top: in `on`, and while the lock survives the tick, one instance scans and claims and the run cap and budget apply to the whole fleet; and the logs show one run per hour. It must never become the only guard: the lock can be lost in the middle of a tick (connection drop, shutdown after the drain bound), and `off` and `shadow` run every instance's tick. Any future change that relies on "only the leader runs this" for money correctness needs its own ADR and a row-level guard first.

## Consequences

- With `on`, a scaled-out deployment runs each wrapped job once per schedule; with one instance nothing visible changes except one short extra connection per tick.
- Leader election is per tick, not sticky: whichever instance's node-cron fires first wins that tick. Clock skew between instances only changes who wins.
- A Postgres outage makes `on` skip ticks (logged) instead of running them into errors.
- No migration, no openapi change.

## Rollout

`off` (default) → `shadow` → `on`, per `docs/test-plans/api-cron-leader.md`. With one instance, `shadow` should log nothing; a `cron.leader.skipped_would_have` line then means a second process (a stray `dev` run against the same database, a second container) is running the crons.

## Removal signal

Per the roadmap's rules for "adopted for learning": keep it while it is cheap and flagged `off` or `on` without incidents. Remove it (new ADR, flag off for a week, one commit) if it causes a skipped payout that the next tick does not recover, or if the API moves to a scheduler that runs each job once by construction.

## Rollback

Set `CRON_LEADER=off` and restart. Nothing is stored, so there is nothing to clean up.
