import { createHash } from "node:crypto";
import type Stripe from "stripe";
import {
  STRIPE_IDEMPOTENCY_DIGEST_LENGTH,
  STRIPE_IDEMPOTENCY_WINDOW_MS,
} from "@/infrastructure/constants/payments.constants.js";
import { stripe } from "./stripe.client.js";

export interface StripeIdempotencyWindow {
  index: number;
  endsAtSeconds: number;
}

const compareKeys = ([a]: [string, unknown], [b]: [string, unknown]) =>
  a < b ? -1 : a > b ? 1 : 0;

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(compareKeys)
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  }
  return value;
};

export const stripeParamsDigest = (params: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(canonical(params)))
    .digest("hex")
    .slice(0, STRIPE_IDEMPOTENCY_DIGEST_LENGTH);

export const stripeIdempotencyWindow = (
  nowMs: number = Date.now(),
): StripeIdempotencyWindow => {
  const index = Math.floor(nowMs / STRIPE_IDEMPOTENCY_WINDOW_MS);
  return {
    index,
    endsAtSeconds: ((index + 1) * STRIPE_IDEMPOTENCY_WINDOW_MS) / 1000,
  };
};

export const stripeIdempotencyKey = (
  identity: readonly string[],
  params: unknown,
): string => [...identity, stripeParamsDigest(params)].join(":");

export const customerIdempotencyKey = (
  accountId: string,
  window: StripeIdempotencyWindow,
  params: Stripe.CustomerCreateParams,
): string =>
  stripeIdempotencyKey(["customer", accountId, String(window.index)], params);

export const checkoutIdempotencyKey = (
  identity: readonly string[],
  window: StripeIdempotencyWindow,
  params: Stripe.Checkout.SessionCreateParams,
): string =>
  stripeIdempotencyKey(["checkout", ...identity, String(window.index)], params);

export type ConnectAccountCreateParams = NonNullable<
  Parameters<typeof stripe.v2.core.accounts.create>[0]
>;

export const connectAccountIdempotencyKey = (
  owner: readonly string[],
  window: StripeIdempotencyWindow,
  params: ConnectAccountCreateParams,
): string =>
  stripeIdempotencyKey(
    ["connect-account", ...owner, String(window.index)],
    params,
  );

export const createConnectAccount = (
  owner: readonly string[],
  params: ConnectAccountCreateParams,
) =>
  stripe.v2.core.accounts.create(params, {
    idempotencyKey: connectAccountIdempotencyKey(
      owner,
      stripeIdempotencyWindow(),
      params,
    ),
  });

export const createStripeCustomer = (
  accountId: string,
  params: Stripe.CustomerCreateParams,
) =>
  stripe.customers.create(params, {
    idempotencyKey: customerIdempotencyKey(
      accountId,
      stripeIdempotencyWindow(),
      params,
    ),
  });

export const createCheckoutSession = (
  identity: readonly string[],
  build: (
    window: StripeIdempotencyWindow,
  ) => Stripe.Checkout.SessionCreateParams,
) => {
  const window = stripeIdempotencyWindow();
  const params = build(window);
  return stripe.checkout.sessions.create(params, {
    idempotencyKey: checkoutIdempotencyKey(identity, window, params),
  });
};
