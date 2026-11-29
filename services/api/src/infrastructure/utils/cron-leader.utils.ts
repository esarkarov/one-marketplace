import { createHash } from "node:crypto";
import { env } from "@/config/env.js";
import { logger } from "@/config/logger.js";
import { tryAdvisoryLock } from "@/database/advisory-lock.js";
import { errorCodeForLog } from "@/shared/logging/sanitize-log.js";

export const CRON_LEADER_KEY_NAMESPACE = "onemarketplace:cron-leader:";

export const CRON_JOB_NAMES = [
  "freelancer-payouts",
  "refund-reconciliation",
  "orphan-payment-detection",
  "stripe-event-retention",
] as const;

export type CronJobName = (typeof CRON_JOB_NAMES)[number];

export type CronLeaderMode = "off" | "shadow" | "on";

export type CronLeaderOutcome<T> = { ran: true; value: T } | { ran: false };

export interface CronLeaderOptions {
  mode?: CronLeaderMode;
  tryLock?: typeof tryAdvisoryLock;
}

export const cronLockKey = (name: string): bigint =>
  createHash("sha256")
    .update(`${CRON_LEADER_KEY_NAMESPACE}${name}`)
    .digest()
    .readBigInt64BE(0);

const errorTag = (error: unknown): string =>
  errorCodeForLog(error) ??
  (error instanceof Error ? error.name : "UnknownError");

const logSafely = async (write: () => Promise<void>): Promise<void> => {
  try {
    await write();
  } catch {
    return;
  }
};

export const runAsCronLeader = async <T>(
  name: CronJobName,
  tick: () => Promise<T>,
  options: CronLeaderOptions = {},
): Promise<CronLeaderOutcome<T>> => {
  const mode = options.mode ?? env.cronLeader;
  if (mode === "off") return { ran: true, value: await tick() };

  const attributes = { "cron.job": name, "cron.leader_mode": mode };
  const tryLock = options.tryLock ?? tryAdvisoryLock;
  let session: Awaited<ReturnType<typeof tryAdvisoryLock>>;
  try {
    session = await tryLock(cronLockKey(name), {
      onLost: (error) =>
        void logSafely(() =>
          logger.error({
            message: "Cron leader lock connection lost during a tick",
            eventName: "cron.leader.lock_lost",
            attributes: { ...attributes, "error.code": errorTag(error) },
          }),
        ),
    });
  } catch (error) {
    await logSafely(() =>
      logger.warn({
        message: "Cron leader lock could not be checked",
        eventName: "cron.leader.lock_failed",
        attributes: { ...attributes, "error.code": errorTag(error) },
      }),
    );
    if (mode === "on") return { ran: false };
    return { ran: true, value: await tick() };
  }

  if (!session.acquired) {
    if (mode === "on") {
      await logSafely(() =>
        logger.info({
          message: "Cron tick skipped: another instance holds the lock",
          eventName: "cron.leader.skipped",
          attributes,
        }),
      );
      return { ran: false };
    }
    await logSafely(() =>
      logger.warn({
        message: "Cron tick would have been skipped: lock held elsewhere",
        eventName: "cron.leader.skipped_would_have",
        attributes,
      }),
    );
    return { ran: true, value: await tick() };
  }

  try {
    return { ran: true, value: await tick() };
  } finally {
    await session.release();
  }
};
