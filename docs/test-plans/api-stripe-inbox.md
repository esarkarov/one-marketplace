# Operator note: Stripe event inbox, shadow to on

## Scope

`STRIPE_EVENT_INBOX` for the three Stripe webhooks: `POST /api/v1/connects/webhook`, `/contracts/webhook` and `/identity/webhook` (ADR 0031, roadmap 2.2). The Daily webhook keeps its Redis dedupe and is not covered.

Use test-mode Stripe keys and throwaway credentials only. Never print or paste the real `.env`, and never put a webhook secret, an API key or a connection string with a password on a shared command line. Read tables with `psql` inside the Postgres container. Replays come from the Stripe dashboard ("Resend" on an event) or the Stripe CLI logged in to a test account; this note gives no request with credentials.

Money-path rule (`04-learning-roadmap.md`, Part 4): do not run `shadow` in the same week as another money-path pattern that is still observing (for example `OUTBOX_MODE=shadow` on contracts sites or `REFUND_RECONCILIATION_MODE` changes). Switching back is one variable and needs no drain.

## Modes

| Mode     | Rows                                     | Redelivery of a handled event                       | Concurrent same event              |
| -------- | ---------------------------------------- | --------------------------------------------------- | ---------------------------------- |
| `off`    | none                                     | handled again (business keys decide, as before)     | both handled                       |
| `shadow` | one per endpoint and event, marked after | handled again; `stripe.event.dedupe_hit` logged     | both handled; one hit logged       |
| `on`     | one per endpoint and event, marked in-tx | 200, nothing runs; `stripe.event.dedupe_hit` logged | one handles, the other answers 409 |

## Signals

| Signal                           | Kind       | Meaning                                                                                                                                     | Action                                                               |
| -------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `stripe.event.dedupe_hit`        | log, info  | a delivery found its event already recorded (`stripe_event.outcome`)                                                                        | expected for Stripe retries and resends; compare with the dashboard  |
| `stripe.event.failed`            | log, warn  | the handler threw; the row is `FAILED` with an error code                                                                                   | Stripe redelivers; persistent ones need the existing payment alerts  |
| `stripe.event.claim_lost`        | log, warn  | the 5 minute lease expired while a delivery was still running                                                                               | should be zero; a business effect was rolled back and will be redone |
| `stripe.event.inbox_unavailable` | log, warn  | shadow: the inbox statement failed and the event was handled without it; on: the mark after the handler failed (500, rerun after the lease) | check Postgres; switch to `off` if it repeats                        |
| `stripe.event.prune_failed`      | log, error | the hourly retention run failed                                                                                                             | check Postgres; rows wait for the next run                           |
| 409 `STRIPE_EVENT_IN_PROGRESS`   | response   | `on` only: another delivery holds the claim                                                                                                 | none; Stripe retries                                                 |

## Checklist: off to shadow

1. Migration `0012_stripe_events.sql` applied (`select count(*) from stripe_events` works).
2. Confirm no other money-path pattern is observing this week.
3. Set `STRIPE_EVENT_INBOX=shadow` and restart the API. Responses must not change.
4. Make one test-mode Connects purchase and one contract checkout. Expect two `CONNECTS` and `CONTRACTS` rows for the same `checkout.session.completed` id (one per endpoint), both `PROCESSED`: `select endpoint, type, status, attempts from stripe_events order by received_at desc limit 10;`
5. Resend one of those events from the dashboard. Expect `stripe.event.dedupe_hit` with `stripe_event.mode=shadow`, `outcome=processed`, and no new credit, contract or refund.
6. Observe for at least a week, and never less than Stripe's three-day retry window (events handled in `off` have no row, so `on` cannot skip their redelivery): `stripe.event.inbox_unavailable` and `stripe.event.claim_lost` stay at zero; `select status, count(*) from stripe_events group by status;` shows no growing `RECEIVED` older than 5 minutes.

## Checklist: shadow to on

1. Every `dedupe_hit` in the shadow week matches a Stripe retry or a manual resend (dashboard, delivery attempts of that event).
2. Every `FAILED` row matches an existing alert (`payment.refund.failed`, `payment.refund.no_payment_intent`) and later turned `PROCESSED`.
3. Set `STRIPE_EVENT_INBOX=on` and restart.
4. Resend a processed event: expect 200, `dedupe_hit` with `mode=on`, and no handler logs (`payment.charge.succeeded`, `payment.unfulfillable`).
5. Parked defect check in test mode: buy Connects with a test freelancer, delete that profile, resend the purchase event. Expect 200 and no refund in the Stripe dashboard.
6. Watch the first 24 hours for `stripe.event.claim_lost` and unexpected 409s.

## Rolling deploys

During a switch, `shadow` and `on` instances may serve together. A `shadow` instance handles an event even if an `on` instance holds the claim; business keys decide, as in `off`. Expect a few `dedupe_hit` or `claim_lost` lines during the rollout window only.

## Going back

Set `STRIPE_EVENT_INBOX=shadow` or `off` and restart. No drain: rows stay, `PROCESSED` ones are pruned after 30 days, and `RECEIVED` or `FAILED` rows are only history. The table is dropped only by a later migration.
