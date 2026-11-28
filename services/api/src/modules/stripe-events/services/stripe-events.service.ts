import { env } from "@/config/env.js";
import { logger } from "@/config/logger.js";
import { db } from "@/database/client.js";
import { ApiError } from "@/shared/errors/api-error.js";
import { errorCodeForLog } from "@/shared/logging/sanitize-log.js";
import {
  STRIPE_EVENT_IN_PROGRESS_CODE,
  STRIPE_EVENT_LAST_ERROR_MAX_LENGTH,
  STRIPE_EVENT_LEASE_MS,
  STRIPE_EVENT_RETENTION_BATCH_SIZE,
  STRIPE_EVENT_RETENTION_MAX_BATCHES,
  STRIPE_EVENT_RETENTION_MS,
} from "@/modules/stripe-events/constants/stripe-events.constants.js";
import {
  claimStripeEvent,
  deleteProcessedStripeEvents,
  findStripeEventStatus,
  markStripeEventFailed,
  markStripeEventProcessed,
} from "@/modules/stripe-events/repositories/stripe-events.repository.js";
import { StripeEventClaimLostError } from "@/modules/stripe-events/utils/stripe-events.errors.js";
import type {
  MarkStripeEventProcessed,
  StripeEventClaim,
  StripeEventDuplicate,
  StripeEventEndpoint,
  StripeEventHandler,
  StripeEventRef,
  StripeEventStatus,
  VerifiedStripeEvent,
} from "@/modules/stripe-events/types/stripe-events.types.js";

type ObservingMode = "shadow" | "on";

const PROCESSED: StripeEventStatus = "PROCESSED";

const errorTag = (error: unknown): string =>
  (
    errorCodeForLog(error) ??
    (error instanceof Error ? error.name : "UnknownError")
  ).slice(0, STRIPE_EVENT_LAST_ERROR_MAX_LENGTH);

const eventAttributes = (ref: StripeEventRef, mode: ObservingMode) => ({
  "stripe.event_id": ref.eventId,
  "stripe.event_type": ref.type,
  "stripe_event.endpoint": ref.endpoint,
  "stripe_event.mode": mode,
});

const logSafely = async (write: () => Promise<void>): Promise<void> => {
  try {
    await write();
  } catch {
    return;
  }
};

const duplicateOf = async (
  ref: StripeEventRef,
): Promise<StripeEventDuplicate> =>
  (await findStripeEventStatus(db, ref)) === PROCESSED
    ? "processed"
    : "in_progress";

const logDuplicate = (
  ref: StripeEventRef,
  mode: ObservingMode,
  outcome: StripeEventDuplicate,
) =>
  logSafely(() =>
    logger.info({
      message:
        mode === "on"
          ? "Stripe event already handled. Skipped."
          : "Stripe event would have been skipped.",
      eventName: "stripe.event.dedupe_hit",
      attributes: {
        ...eventAttributes(ref, mode),
        "stripe_event.outcome": outcome,
      },
    }),
  );

const logClaimLost = (ref: StripeEventRef, mode: ObservingMode) =>
  logSafely(() =>
    logger.warn({
      message: "Stripe event claim was taken over by another delivery.",
      eventName: "stripe.event.claim_lost",
      attributes: eventAttributes(ref, mode),
    }),
  );

const logInboxUnavailable = (
  ref: StripeEventRef,
  mode: ObservingMode,
  error: unknown,
) =>
  logSafely(() =>
    logger.warn({
      message: "Stripe event inbox statement failed.",
      eventName: "stripe.event.inbox_unavailable",
      attributes: {
        ...eventAttributes(ref, mode),
        "error.code": errorTag(error),
      },
    }),
  );

const recordFailure = async (
  ref: StripeEventRef,
  mode: ObservingMode,
  claim: StripeEventClaim,
  error: unknown,
): Promise<void> => {
  const tag = errorTag(error);
  try {
    await markStripeEventFailed(db, ref, claim, tag);
  } catch (markError) {
    await logInboxUnavailable(ref, mode, markError);
  }
  await logSafely(() =>
    logger.warn({
      message: "Stripe event handling failed. Stripe will redeliver.",
      eventName: "stripe.event.failed",
      attributes: {
        ...eventAttributes(ref, mode),
        "stripe_event.attempts": claim.attempts,
        "error.code": tag,
      },
    }),
  );
};

const markAfterHandling = async (
  ref: StripeEventRef,
  mode: ObservingMode,
  claim: StripeEventClaim,
): Promise<void> => {
  const [marked] = await markStripeEventProcessed(db, ref, claim);
  if (marked) return;
  if ((await findStripeEventStatus(db, ref)) !== PROCESSED)
    await logClaimLost(ref, mode);
};

const handleInShadow = async (
  ref: StripeEventRef,
  handle: StripeEventHandler,
): Promise<void> => {
  let claim: StripeEventClaim | undefined;
  try {
    claim = await claimStripeEvent(db, ref, STRIPE_EVENT_LEASE_MS);
    if (!claim) await logDuplicate(ref, "shadow", await duplicateOf(ref));
  } catch (error) {
    claim = undefined;
    await logInboxUnavailable(ref, "shadow", error);
  }

  try {
    await handle(undefined);
  } catch (error) {
    if (claim) await recordFailure(ref, "shadow", claim, error);
    throw error;
  }

  if (!claim) return;
  try {
    await markAfterHandling(ref, "shadow", claim);
  } catch (error) {
    await logInboxUnavailable(ref, "shadow", error);
  }
};

const handleOn = async (
  ref: StripeEventRef,
  handle: StripeEventHandler,
): Promise<void> => {
  const claim = await claimStripeEvent(db, ref, STRIPE_EVENT_LEASE_MS);
  if (!claim) {
    const outcome = await duplicateOf(ref);
    await logDuplicate(ref, "on", outcome);
    if (outcome === "processed") return;
    throw new ApiError(
      409,
      "Stripe event is already being processed.",
      STRIPE_EVENT_IN_PROGRESS_CODE,
    );
  }

  const markProcessed: MarkStripeEventProcessed = async (executor) => {
    const [marked] = await markStripeEventProcessed(executor, ref, claim);
    if (!marked) throw new StripeEventClaimLostError();
  };

  try {
    await handle(markProcessed);
  } catch (error) {
    if (error instanceof StripeEventClaimLostError)
      await logClaimLost(ref, "on");
    await recordFailure(ref, "on", claim, error);
    throw error;
  }

  try {
    await markAfterHandling(ref, "on", claim);
  } catch (error) {
    await logInboxUnavailable(ref, "on", error);
    throw error;
  }
};

export const handleStripeEventOnce = (
  endpoint: StripeEventEndpoint,
  event: VerifiedStripeEvent,
  handle: StripeEventHandler,
): Promise<void> => {
  const mode = env.stripeEventInboxMode;
  if (mode !== "shadow" && mode !== "on") return handle(undefined);
  const ref: StripeEventRef = {
    endpoint,
    eventId: event.id,
    type: event.type,
  };
  return mode === "on" ? handleOn(ref, handle) : handleInShadow(ref, handle);
};

export const sweepProcessedStripeEvents = async (): Promise<number> => {
  let deleted = 0;
  for (let batch = 0; batch < STRIPE_EVENT_RETENTION_MAX_BATCHES; batch += 1) {
    const count = await deleteProcessedStripeEvents(
      db,
      STRIPE_EVENT_RETENTION_MS,
      STRIPE_EVENT_RETENTION_BATCH_SIZE,
    );
    deleted += count;
    if (count < STRIPE_EVENT_RETENTION_BATCH_SIZE) break;
  }
  return deleted;
};
