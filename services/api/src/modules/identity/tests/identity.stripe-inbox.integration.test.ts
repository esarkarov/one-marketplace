import express from "express";
import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  completeIdentityVerification: vi.fn(),
}));

vi.mock("@/config/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/env.js")>();
  return {
    ...original,
    env: { ...original.env, stripeIdentityWebhookSecret: "whsec_identity" },
  };
});

vi.mock("@/infrastructure/payments/stripe.client.js", () => ({
  stripe: { webhooks: { constructEvent: mocks.constructEvent } },
}));

vi.mock("@/modules/identity/services/identity.service.js", () => ({
  completeIdentityVerification: mocks.completeIdentityVerification,
}));

import { pool } from "@/database/client.js";
import { ApiError } from "@/shared/errors/api-error.js";
import { assertTestDatabase } from "@/test/setup/assert-test-database.js";
import {
  STRIPE_EVENT_INBOX_MODES,
  deleteStripeEventRows,
  resetStripeEventInboxMode,
  setStripeEventInboxMode,
  stripeEventRows,
  testStripeEventId,
} from "@/test/support/stripe-event-inbox.js";

const { identityWebhook } =
  await import("@/modules/identity/controllers/identity.controller.js");
const { errorHandler } = await import("@/middleware/error/error.middleware.js");

const EVENT_PREFIX = "identity_inbox_it_";

const app = express();
app.use((req, _res, next) => {
  req.logger = {
    warn: async () => undefined,
    info: async () => undefined,
    error: async () => undefined,
  } as unknown as typeof req.logger;
  next();
});
app.post("/webhook", express.raw({ type: "*/*" }), identityWebhook);
app.use(errorHandler);

const deliver = (eventId: string) => {
  mocks.constructEvent.mockReturnValue({
    id: eventId,
    type: "identity.verification_session.verified",
    data: { object: { id: "vs_1", status: "verified", metadata: {} } },
  });
  return request(app)
    .post("/webhook")
    .set("content-type", "application/json")
    .set("stripe-signature", "good")
    .send("{}");
};

beforeAll(async () => {
  assertTestDatabase(process.env.DATABASE_URL, process.env.POSTGRES_DB);
  await deleteStripeEventRows(EVENT_PREFIX);
});

afterAll(async () => {
  resetStripeEventInboxMode();
  await deleteStripeEventRows(EVENT_PREFIX);
  await pool.end();
});

beforeEach(() => {
  mocks.constructEvent.mockReset();
  mocks.completeIdentityVerification.mockReset();
  mocks.completeIdentityVerification.mockResolvedValue(undefined);
});

afterEach(() => {
  resetStripeEventInboxMode();
});

describe.each(STRIPE_EVENT_INBOX_MODES)(
  "identity webhook with STRIPE_EVENT_INBOX=%s",
  (mode) => {
    it("handles a redelivery only when the inbox is not on", async () => {
      setStripeEventInboxMode(mode);
      const eventId = testStripeEventId(EVENT_PREFIX);

      const first = await deliver(eventId);
      const second = await deliver(eventId);

      expect([first.status, second.status]).toEqual([200, 200]);
      expect(mocks.completeIdentityVerification).toHaveBeenCalledTimes(
        mode === "on" ? 1 : 2,
      );
      expect(
        (await stripeEventRows([eventId])).map((row) => row.status),
      ).toEqual(mode === "off" ? [] : ["PROCESSED"]);
    });

    it("keeps the error answer and lets Stripe retry a failed event", async () => {
      setStripeEventInboxMode(mode);
      const eventId = testStripeEventId(EVENT_PREFIX);
      mocks.completeIdentityVerification.mockRejectedValueOnce(
        new ApiError(404, "Identity account not found."),
      );

      const failed = await deliver(eventId);
      const retried = await deliver(eventId);

      expect([failed.status, retried.status]).toEqual([404, 200]);
      expect(mocks.completeIdentityVerification).toHaveBeenCalledTimes(2);
      expect(await stripeEventRows([eventId])).toEqual(
        mode === "off"
          ? []
          : [
              expect.objectContaining({
                endpoint: "IDENTITY",
                status: "PROCESSED",
                attempts: 2,
                last_error: null,
              }),
            ],
      );
    });
  },
);
