# Operator note: cron leader, shadow to on

## Scope

`CRON_LEADER` for the four node-cron jobs in `services/api`: `freelancer-payouts` (hourly at :00), `refund-reconciliation` (every 15 minutes), `orphan-payment-detection` (hourly at :17) and `stripe-event-retention` (hourly at :41) (ADR 0032, roadmap 2.5). The outbox relay, the dead-letter monitor and SSE heartbeats are not covered.

The API runs as one instance today. This flag changes nothing visible with one instance; its job is to make a second instance safe and quiet. Never put a connection string with a password on a shared command line; read Postgres with `psql` inside the container.

## Modes

| Mode     | Lock                                | Lock held elsewhere                                | Lock cannot be checked                         |
| -------- | ----------------------------------- | -------------------------------------------------- | ---------------------------------------------- |
| `off`    | none, no extra connection           | tick runs (today)                                  | n/a                                            |
| `shadow` | taken and held for the tick if free | tick runs; `cron.leader.skipped_would_have` (warn) | tick runs; `cron.leader.lock_failed` (warn)    |
| `on`     | taken and held for the tick if free | tick skipped; `cron.leader.skipped` (info)         | tick skipped; `cron.leader.lock_failed` (warn) |

## Signals

| Signal                           | Kind       | Meaning                                                  | Action                                                                     |
| -------------------------------- | ---------- | -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `cron.leader.skipped_would_have` | log, warn  | shadow: another process held the job's lock at tick time | with one instance: find the second process running crons                   |
| `cron.leader.skipped`            | log, info  | on: another instance ran this tick                       | expected once per job and tick per extra instance                          |
| `cron.leader.lock_failed`        | log, warn  | the lock connection or query failed (`error.code`)       | check Postgres and connection limits; `on` skipped the tick                |
| `cron.leader.lock_lost`          | log, error | the lock connection died during a tick                   | the tick continued; row claims keep it correct; check Postgres if repeated |

All four are counted (`app.log.events`, attribute `cron.job`).

While a tick holds its lock, it is visible in Postgres:

```sql
select a.pid, a.application_name, a.backend_start, l.classid, l.objid
from pg_locks l join pg_stat_activity a using (pid)
where l.locktype = 'advisory' and a.application_name = 'onemarketplace-cron-leader';
```

## Checklist: off to shadow

1. Confirm no other money-path pattern is in its observation week (roadmap Part 4 rule; payouts and refunds run through this flag).
2. Set `CRON_LEADER=shadow` and restart the API. Expect the usual `*.scheduled` lines at start and nothing new.
3. Wait for :00 or set a quiet hour to watch the payout run. During the run the query above shows one row; after it, none.
4. Observe for one week. With one instance: zero `cron.leader.skipped_would_have`, zero `cron.leader.lock_failed`, zero `cron.leader.lock_lost`. Payout, refund and orphan logs look as before (`payout.run.*`, `refund.reconcile.*`, `payment.orphan.*`).
5. Optional, local only: start a second API process against the same local database (another port). When two ticks of the same job overlap, the later one logs `cron.leader.skipped_would_have` and both still run. Quick jobs (retention on an empty table) may finish before the second fires, so no line is also a valid result; a payout run with due rows overlaps reliably.

## Checklist: shadow to on

1. Week of shadow clean as in step 4 above.
2. Set `CRON_LEADER=on` and restart. Nothing else changes.
3. Check the next payout hour: one `payout.run.*` summary, zero `cron.leader.skipped` with one instance.
4. Optional, local only: with two processes, each tick logs one `cron.leader.skipped` on one of them and the job runs once.
5. If `cron.leader.lock_failed` appears more than once in a day, set `off` and investigate; skipped ticks are recovered by the next tick, but a persistent failure means the jobs stop running.

## Rollback

`CRON_LEADER=off` and restart. Nothing is stored; no drain is needed. At shutdown, held locks are released before the pool closes ("cron leader locks" step).
