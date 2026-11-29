import cron from "node-cron";
import { logger } from "@/config/logger.js";
import { runAsCronLeader } from "@/infrastructure/utils/cron-leader.utils.js";
import { errorCodeForLog } from "@/shared/logging/sanitize-log.js";
import {
  STRIPE_EVENT_RETENTION_CRON_EXPRESSION,
  STRIPE_EVENT_RETENTION_MS,
} from "./constants/stripe-events.constants.js";
import { sweepProcessedStripeEvents } from "./services/stripe-events.service.js";

let retentionTask: ReturnType<typeof cron.schedule> | undefined;
let inFlightRun: Promise<void> | undefined;

const logSafely = async (write: () => Promise<void>): Promise<void> => {
  try {
    await write();
  } catch {
    return;
  }
};

const runRetention = async (): Promise<void> => {
  try {
    const outcome = await runAsCronLeader(
      "stripe-event-retention",
      sweepProcessedStripeEvents,
    );
    if (!outcome.ran) return;
    const deleted = outcome.value;
    if (deleted === 0) return;
    await logSafely(() =>
      logger.info({
        message: "Processed Stripe events pruned",
        eventName: "stripe.event.pruned",
        attributes: { "stripe_event.deleted": deleted },
      }),
    );
  } catch (error) {
    await logSafely(() =>
      logger.error({
        message: "Stripe event retention run failed",
        eventName: "stripe.event.prune_failed",
        attributes: {
          "error.code":
            errorCodeForLog(error) ??
            (error instanceof Error ? error.name : "UnknownError"),
        },
      }),
    );
  }
};

const trackRun = async (): Promise<void> => {
  if (inFlightRun) return;
  const run: Promise<void> = runRetention().finally(() => {
    if (inFlightRun === run) inFlightRun = undefined;
  });
  inFlightRun = run;
  await run;
};

export const startStripeEventRetentionCron = (): void => {
  if (retentionTask) return;
  retentionTask = cron.schedule(
    STRIPE_EVENT_RETENTION_CRON_EXPRESSION,
    () => trackRun(),
    { name: "stripe-event-retention" },
  );
  void logger.info({
    message: "Stripe event retention cron scheduled",
    eventName: "stripe.event.retention_scheduled",
    attributes: {
      "cron.expression": STRIPE_EVENT_RETENTION_CRON_EXPRESSION,
      "stripe_event.retention_ms": STRIPE_EVENT_RETENTION_MS,
    },
  });
};

export const stopStripeEventRetentionCron = async (): Promise<void> => {
  const task = retentionTask;
  retentionTask = undefined;
  try {
    await task?.destroy();
  } catch {
    return;
  }
};

export const runStripeEventRetentionNow = (): Promise<void> => trackRun();

export const waitForStripeEventRetentionRun = (): Promise<void> =>
  inFlightRun ?? Promise.resolve();
