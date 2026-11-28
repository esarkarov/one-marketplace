export const STRIPE_PERMANENT_REFUND_ERROR_CODES = [
  "charge_not_refundable",
  "refund_disputed_payment",
  "resource_missing",
] as const;

export const STRIPE_IDEMPOTENCY_WINDOW_MS = 10 * 60_000;
export const STRIPE_IDEMPOTENCY_DIGEST_LENGTH = 32;
