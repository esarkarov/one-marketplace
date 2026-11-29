# 0030: Derived Stripe idempotency keys on checkout and customer creates

Status: accepted (2026-11-29, learning roadmap item 2.1). Label: needed (correctness). Supersedes the sentence "Session creation has no idempotency key." of ADR 0008 (M2).

## Context

Stripe deduplicates a `POST` by its `Idempotency-Key` for about 24 hours and rejects a reused key whose parameters differ (`https://docs.stripe.com/api/idempotent_requests`). The SDK generates a random key per request and reuses it only for its own internal retries, so a client retry, a double click or a repeated request after a lost response created a second object. Keys sent before this change:

| Call                                                        | File and function                                                                                                            | Key before                             | Second object on retry or redelivery                                                    |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------- |
| `checkout.sessions.create` (freelancer Connects)            | `connects.service.ts` `createConnectsCheckout`                                                                               | SDK random                             | yes: a second open session; paying both buys twice                                      |
| `checkout.sessions.create` (agency Connects)                | `connects.service.ts` `createAgencyConnectsCheckout`                                                                         | SDK random                             | yes, same                                                                               |
| `checkout.sessions.create` (contract first payment)         | `contracts.checkout.service.ts` `createContractCheckout`                                                                     | SDK random                             | yes: a second session; a second payment is refunded by the duplicate path (ADR 0008 M2) |
| `checkout.sessions.create` (milestone funding)              | `contracts.checkout.service.ts` `createMilestoneFundingCheckout`                                                             | SDK random                             | yes, same                                                                               |
| `customers.create`                                          | `connects.service.ts` (both checkouts), `contracts.checkout.service.ts`, `client.service.ts` `getClientFinanceManagementUrl` | SDK random                             | yes: a duplicate Stripe customer when the stored id write fails or two requests race    |
| `refunds.create`                                            | `infrastructure/payments/stripe.refunds.ts` `refundTarget`                                                                   | derived `refund:<pi>:<reason>[suffix]` | no (ADR 0008, ADR 0023)                                                                 |
| `transfers.create`                                          | `payouts.service.ts` `processCandidate`                                                                                      | derived and stored `payout:<id>:<n>`   | no (ADR 0005)                                                                           |
| `identity.verificationSessions.create`                      | `identity.service.ts`                                                                                                        | SDK random                             | a second verification session; no money moves                                           |
| `v2.core.accounts.create`, `v2.core.accountLinks.create`    | `freelancer.earnings.service.ts`, `agency.earnings.service.ts`                                                               | SDK random                             | a second connected account if the stored id write fails; no money moves                 |
| `billingPortal.sessions.create`, `accounts.createLoginLink` | `client.service.ts`, earnings services                                                                                       | SDK random                             | a second short-lived link; harmless                                                     |

The roadmap (`docs/research/backend-evolution/04-learning-roadmap.md`, 2.1; `03-roadmap.md` row 34 option B) asks for server-side keys derived from the business identity: account and plan, or milestone, plus a 10-minute bucket, with no header, table or frontend change.

## Decision

1. `infrastructure/payments/stripe.idempotency.ts` builds every key as `<identity parts>:<digest>`, where the digest is the first 32 hex characters of the SHA-256 of the request parameters as canonical JSON (keys sorted, `undefined` dropped). The same action with the same parameters gives the same key; any parameter change gives a new key, so Stripe never sees one key with two parameter sets and never answers `idempotency_error`.
2. Checkout sessions use `createCheckoutSession(identity, build)` and a 10-minute window (`STRIPE_IDEMPOTENCY_WINDOW_MS`, `infrastructure/constants/payments.constants.ts`): key `checkout:<identity>:<window index>:<digest>`. Identities: `connects:<freelancer account id>:<plan>:<purchase count>`, `agency-connects:<agency id>:<plan>:<purchase count>`, `contract-offer:<proposal id>`, `milestone:<milestone id>`. The purchase count (`countConnectsPurchases`, rows in `connects_purchase_history` for that owner) only grows, so once a purchase is credited the next Connects checkout of the same plan gets a new key instead of the completed session.
3. Contract and milestone sessions set `expires_at` to the window end plus 35 minutes (35 to 45 minutes from creation, inside Stripe's 30 minutes to 24 hours) instead of now plus 35 minutes, so a repeat in the same window sends identical parameters. Connects sessions keep Stripe's default expiry.
4. Customers use `createStripeCustomer(accountId, params)`: key `customer:<account id>:<window index>:<digest>`, with the same 10-minute window. Stripe saves a 500 under its key, so a key without a window would replay one failed create for about 24 hours and block every checkout and the billing portal of that account; the stored `stripe_customer_id` covers anything slower than a race or a crashed id write. The client billing portal and the contract checkout send the same parameters for a client and so share the key.
5. Refund and payout transfer keys are unchanged. No call moved and no database write changed order: each create still happens at the same point, and the stored customer id is written after the customer create as before.
6. Out of scope (no money moves): identity verification sessions, connected account and account link creates, billing portal and login links.

## Consequences

- A double click, a client retry or a lost response within the window returns the first session (same URL) instead of a second payable session; a crash between the customer create and the stored id write no longer leaves a duplicate customer if the request is repeated within the window.
- A repeat after the first session was paid returns that completed session only until the payment is recorded: for Connects until the webhook credits it (the purchase count then changes the key), which also stops a double payment in that gap; contract and milestone checkouts answer 409 once paid.
- Stripe saves a 5xx result under its key, so after a Stripe server error the same checkout or customer create replays that error until the window ends (at most 10 minutes); the next window sends a new key.
- Two clicks on either side of a window boundary still create two sessions; the existing duplicate-payment refunds (ADR 0008 M2) still cover a second payment. For Connects a second payment across a boundary is a second legitimate purchase, as before. Two concurrent requests with one key: Stripe answers the second with 409 while the first runs, and stripe-node (default `maxNetworkRetries` 2, `stripe.client.ts` sets none) retries a 409, so the second usually receives the replayed session; only a first request still running after both retries surfaces as a Stripe error.
- The session expiry is up to 10 minutes longer; the orphan detector's 2 hour minimum age (ADR 0008) is still above it.
- Tests: `stripe.idempotency.test.ts` (digest ignores key order and changes with any value; window boundaries; same identity, window and parameters give one key, another identity, window or parameter gives another; length under 255; customer keys change with the window; wrappers pass the key), `connects.idempotency.test.ts` (freelancer and agency: same purchase twice gives the same customer and session keys; another plan, account, agency, window or a credited purchase gives another key; freelancer and agency keys never collide), `contracts.payment-recovery.integration.test.ts` "checkout sessions" (contract and milestone keys, expiry 35 to 45 minutes, same checkout twice gives the same key and parameters, another proposal, window or requirements gives another key, offer and milestone keys never collide), and the key shape in the agency, client, connects and contracts contract tests. Stripe is mocked; no network.
- Mutation checks: a random suffix on the checkout key fails 7 tests across the three files above; dropping the window from the customer key fails 5.
- Review (2026-11-29): reviewer and architect both asked for the customer window and for a way out of the Connects block; both are applied above with tests.
- Reverse: revert. Keys already sent expire at Stripe after about 24 hours.

## Update 2026-11-29: Stripe event inbox (ADR 0031)

No key changes. The inbox does not alter any create or refund call, and the Connects purchase count still comes from `connects_purchase_history`. A count that drops because an owner was deleted (cascade) only affects the next checkout key of an owner that no longer exists. With `STRIPE_EVENT_INBOX=on` a redelivered webhook that was already processed no longer reaches the refund path, so the refund keys of ADR 0008 are sent only for events that are new or were not completed.

## Update 2026-11-29: Connect account creates (label: needed)

Supersedes "connected account ... creates" in Decision item 6; account link, billing portal and login link creates stay out of scope.

### Race

`getFreelancerPayoutManagementUrl` (`freelancer.earnings.service.ts`) and `getAgencyPayoutManagementUrl` (`agency.earnings.service.ts`) read the owner row, and when `stripe_connect_account_id` was null called `stripe.v2.core.accounts.create` with the SDK's random key, then stored the id with an unconditional `UPDATE ... WHERE owner`. Two concurrent onboarding-link requests for one owner:

1. A and B both read `stripe_connect_account_id = null`.
2. A creates `acct_A`, B creates `acct_B` (two random keys, two accounts).
3. A stores `acct_A` and answers with a link for `acct_A`.
4. B stores `acct_B` over it and answers with a link for `acct_B`.
5. The user completes onboarding in A's tab; payouts (ADR 0005) use the stored `acct_B`, which was never onboarded.

### Decision

1. `createConnectAccount(owner, params)` in `stripe.idempotency.ts` sends `connect-account:<owner type>:<owner id>:<window index>:<digest>`. The owner is `freelancer` with `accounts.id` or `agency` with `agency_metadata.id` (public ids, never a Clerk id). It uses the same 10-minute window as customers. Stripe documents for v1 that a 5xx result is saved under its key for about 24 hours; this is an API v2 endpoint whose retention and replay rules were not verified here, so the window is the safe choice either way: a saved failure blocks payout onboarding for at most 10 minutes, and a boundary crossing is covered by the conditional store below. Concurrent requests are milliseconds apart and share the window, so Stripe returns one account to both.
2. The id is stored with a conditional update, `setStripeConnectAccountIdIfUnset` (auth) and `setAgencyStripeConnectAccountIdIfUnset` (agency): `... WHERE <owner> AND stripe_connect_account_id IS NULL RETURNING`. When no row is returned, the service re-reads the stored id and builds the account link or login link for that id (retrieving its requirements), never for the account it just created. This covers a race across a window boundary, a params change between the two requests (another email or country gives another key) and any create slower than the window.
3. When the created account lost and differs from the stored one, the service logs `connect.account.orphaned` (warn, counted in `COUNTED_LOG_EVENTS`) with `owner.type`, `owner.id` and both Stripe account ids, no email or other personal data. Nothing is deleted: an orphaned account holds no balance and receives no transfer because payouts read only the stored id. Alert on the name; cleanup is manual in the Stripe dashboard.
4. Order is unchanged: create, then store, then link. No migration, no openapi change, and refund, payout transfer, checkout and customer keys are unchanged.

### Consequences

- Two concurrent requests in one window get one account. Stripe answers the second with 409 while the first runs; `stripe.client.ts` sets no `maxNetworkRetries`, so stripe-node 23 retries it up to 2 times (0.5 s initial backoff). If the first create is still running after both retries, the second request answers 500 `system.request.failed`; nothing wrong is stored and a retry by the user succeeds. Across a boundary both are created, one is stored, and both responses link to the stored account.
- When the store loses and the owner row is gone, the created account is logged as `connect.account.orphaned` with a null stored id before the 404.
- A repeat within the window after a crash between create and store returns the same account instead of a second one.
- Tests: `freelancer.connect-account.integration.test.ts` and `agency.connect-account.integration.test.ts` (two requests blocked on a held row lock with `raceBlocked`, released together: one stored account, both links for it, one `connect.account.orphaned` without personal data; same account from Stripe logs nothing; the losing agency request goes to onboarding for the stored account; same owner in one window sends the same key, another owner another key; a stored account never calls create), `stripe.idempotency.test.ts` (key shape, owner, type, params and window changes, wrapper passes the key), `metrics.test.ts` (name counted, size 33). Stripe is mocked; no network.
- Mutation checks: an unconditional store fails the freelancer race test; dropping the key fails the wrapper test and both same-key tests.
- Client path, not changed: `getClientFinanceManagementUrl` (`client.service.ts`) and the Connects and contract checkouts store `stripe_customer_id` with an unconditional `setStripeCustomerId` after a keyed customer create. Within a window the key returns one customer; across a boundary two customers are created and the last write wins. No payout destination is involved (a saved payment method can sit on the lost customer), so this is left as a follow-up.
- Reverse: revert. No data change.
