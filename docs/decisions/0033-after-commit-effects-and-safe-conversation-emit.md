# 0033: After-commit effects: no afterCommit helper, conversation emit never throws

Status: accepted (2026-11-29, learning roadmap item 2.3). Label: needed for the emit fix; the `afterCommit` unit of work was investigated and not adopted.

## Context

Roadmap item 2.3 (`docs/research/backend-evolution/04-learning-roadmap.md`) proposed an `afterCommit` queue on a transaction helper to replace the hand-written "effect after commit" sites. An investigation on 2026-11-29 found:

- There is no `runInTransaction` wrapper. The 30 non-test transactions in `services/api/src` call drizzle's `db.transaction` directly; a nested `transaction.transaction` would be a savepoint, and no service nests one.
- No external side effect runs inside a transaction callback or before the commit is certain. Cache writes, auth-cache invalidation, `pushStoredNotification`, `sendUnlessQueued`, `enqueueNotificationAfterCommit`, Socket.IO emits and refunds run after `await db.transaction(...)` returns. The meetings flow builds an `emit` closure inside the transaction and runs it after commit. Effects before a transaction are deliberate and compensated: Daily room (`logOrphanedRoom`), ImageKit uploads (deleted on rollback), the Stripe payout transfer (idempotency key and adoption, ADR 0005), `syncAccountDisplay` (required before the transaction, ADR 0019).
- The remaining gap, a crash between commit and the effect, cannot be closed by an in-process queue. It is closed by the outbox for the RabbitMQ notices when `OUTBOX_MODE=on` (ADR 0029), by client refetch of `GET /notifications` for stored-notice pushes (ADR 0024), and by the TTL and fail-open cache for Connects balances (ADR 0025).
- One real defect: `emitConversationUpdate` (`modules/messaging/messaging.socket.ts`) reads the database after commit (sender public id, participants) and could throw. A committed change then answered 500, and in `acceptOffer` and `finishContractAsParty` the emit runs before `sendUnlessQueued`, so with `OUTBOX_MODE` `off` or `shadow` a throwing emit also skipped the RabbitMQ send. ADR 0024 listed this under "Known limits".

## Decision

1. No `afterCommit` helper. Services keep returning what their after-commit effects need from the transaction callback and run the effects after `await db.transaction(...)`, as ADR 0014 section 11 requires.
2. `emitConversationUpdate` never throws. Its lookups and emits run in a `try`; a failure is logged at warn as `conversation.emit.failed` with `conversation.id` and the sanitized `error.message` (and `error.code` when present), never message content; a failing log write is swallowed. Without a socket server it returns before any lookup, as before.
3. `conversation.emit.failed` is in `COUNTED_LOG_EVENTS` (`infrastructure/telemetry/metrics.ts`).
4. Call sites are not reordered; what is emitted, the emit and send order and money ordering are unchanged. `publishSystemEventMessage` also reads after commit, but those reads build the message it returns; it is left as is, its emit is now safe through item 2, and its only callers (meetings) already catch and log.

## Consequences

- A failed lookup or emit after commit no longer turns a committed change into a 500 and no longer skips the direct notification send in `off` or `shadow`. Callers: `contracts.checkout.service.ts` (milestone funded webhook), `contracts.lifecycle.service.ts` (contract created webhook, `acceptOffer`, `notifyCancellation`, `finishContractAsParty`), `contracts.milestones.service.ts` (add, submit, review), `proposals.review.service.ts` (interview start), `messaging.messages.service.ts` (send message), `messaging.system-events.service.ts` (system events).
- Clients that miss a `conversation:update` recover on the next conversation list fetch, as with any dropped socket event.
- Tests: `messaging.socket-emit.test.ts` (participant and sender lookup failures resolve and log once, a rejecting logger does not throw, the success path emits to every participant room with no log, no server means no lookup); `contracts.outbox.integration.test.ts`, "conversation emit failure after commit" (`acceptOffer` and `finishContractAsParty` with the real emit and a failing participant lookup in `off` and `shadow`: the call resolves, the change commits, every notice is sent directly and one `conversation.emit.failed` is logged; the success path logs nothing); `metrics.test.ts` (count 32 and the new name). Mutation check: with the catch rethrowing, all four integration failure cases and the three unit failure cases fail.
- Revisit an `afterCommit` helper only if a service needs an effect that must not run on rollback and cannot be returned from the callback, or if nested transactions appear.
