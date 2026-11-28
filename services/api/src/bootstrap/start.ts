import { createServer, type Server } from "node:http";
import { SERVICE_NAME } from "@/config/constants.js";
import { env } from "@/config/env.js";
import { logger } from "@/config/logger.js";
import { app } from "@/app.js";
import { errorLogAttributes } from "@/shared/logging/sanitize-log.js";
import {
  connectRedis,
  disconnectRedis,
} from "@/infrastructure/cache/redis.client.js";
import {
  closeRabbit,
  isRabbitEnabled,
} from "@/infrastructure/events/rabbitmq.client.js";
import {
  startDeadLetterMonitor,
  stopDeadLetterMonitor,
} from "@/infrastructure/events/notification.monitor.js";
import {
  registerEventLoopGauge,
  registerOutboxGauges,
  registerPoolGauges,
} from "@/infrastructure/telemetry/gauges.js";
import { pool } from "@/database/client.js";
import { pingDatabase } from "@/modules/health/index.js";
import { registerNotificationsPush } from "@/modules/notifications/services/notifications.push.service.js";
import {
  startNotificationConsumer,
  stopNotificationConsumer,
} from "@/modules/notifications/notifications.consumer.js";
import { initializeMessagingSocket } from "@/modules/messaging/messaging.socket.js";
import {
  startOrphanPaymentDetectionCron,
  startRefundReconciliationCron,
} from "@/modules/contracts/index.js";
import {
  getOutboxStats,
  startOutboxRelay,
  stopOutboxRelay,
  waitForOutboxRelayRun,
} from "@/modules/outbox/index.js";
import { startPayoutCron } from "@/modules/payouts/payouts.cron.js";
import { startStripeEventRetentionCron } from "@/modules/stripe-events/index.js";
import { handleFatalError } from "./crash-handlers.js";
import { setHttpServer } from "./http-server.js";
import {
  CONNECTION_GRACE_MS,
  exitWithFlush,
  SHUTDOWN_TIMEOUT_MS,
} from "./shutdown.js";

const listen = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => {
    let listening = false;
    server.on("error", (error) => {
      if (!listening) {
        reject(error);
        return;
      }

      void handleFatalError("serverError", error);
    });
    server.listen(env.port, () => {
      listening = true;
      resolve();
    });
  });

export const start = async (): Promise<void> => {
  await pingDatabase();
  await connectRedis();

  const server = createServer(app);
  setHttpServer(server);
  await listen(server);

  registerNotificationsPush();
  const relayOutbox = isRabbitEnabled() && env.outboxMode !== "off";
  if (isRabbitEnabled()) {
    await startNotificationConsumer();
    startDeadLetterMonitor();
  }
  if (relayOutbox) {
    startOutboxRelay();
  }
  if (env.telemetryMode !== "off") {
    registerPoolGauges(pool);
    registerEventLoopGauge();
    if (relayOutbox) registerOutboxGauges(getOutboxStats);
  }
  initializeMessagingSocket(server);
  startPayoutCron();
  startRefundReconciliationCron();
  startOrphanPaymentDetectionCron();
  startStripeEventRetentionCron();
  void logger.info({
    message: `${SERVICE_NAME} listening`,
    eventName: "system.startup",
    attributes: {
      "server.port": env.port,
      "service.environment": env.nodeEnv,
    },
  });
};

const settleWithin = (step: () => Promise<void>, timeoutMs: number) => {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    step().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
};

export const handleStartupFailure = async (error: unknown): Promise<void> => {
  await logger.fatal({
    message: `Failed to start ${SERVICE_NAME}`,
    eventName: "system.startup.failed",
    attributes: {
      "error.name": error instanceof Error ? error.name : "UnknownError",
      ...errorLogAttributes(error),
    },
  });
  await disconnectRedis().catch(() => undefined);
  stopOutboxRelay();
  await settleWithin(waitForOutboxRelayRun, CONNECTION_GRACE_MS);
  await settleWithin(
    () => stopNotificationConsumer(CONNECTION_GRACE_MS),
    2 * CONNECTION_GRACE_MS,
  );
  await stopDeadLetterMonitor().catch(() => undefined);
  await closeRabbit(SHUTDOWN_TIMEOUT_MS).catch(() => undefined);
  await exitWithFlush(1);
};
