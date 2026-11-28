import { randomUUID } from "node:crypto";
import express from "express";
import { eq } from "drizzle-orm";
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
  store: new Map<string, string>(),
  constructEvent: vi.fn(),
  refundsCreate: vi.fn(),
  sessionsRetrieve: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
  beforeCredit: null as (() => Promise<void>) | null,
}));

vi.mock("@/config/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/env.js")>();
  return {
    ...original,
    env: { ...original.env, stripeConnectsWebhookSecret: "whsec_test" },
  };
});

vi.mock("@/config/logger.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/logger.js")>();
  return {
    ...original,
    logger: {
      ...original.logger,
      info: mocks.loggerInfo,
      warn: mocks.loggerWarn,
      error: mocks.loggerError,
    },
  };
});

vi.mock("@/infrastructure/payments/stripe.client.js", () => ({
  stripe: {
    webhooks: { constructEvent: mocks.constructEvent },
    refunds: { create: mocks.refundsCreate },
    checkout: { sessions: { retrieve: mocks.sessionsRetrieve } },
  },
}));

vi.mock("@/infrastructure/cache/redis.client.js", () => ({
  redis: {
    get: async (key: string) => mocks.store.get(key) ?? null,
    expire: async () => true,
    setEx: async (key: string, _ttl: number, value: string) => {
      mocks.store.set(key, value);
      return "OK";
    },
    del: async () => 1,
  },
  connectRedis: async () => undefined,
  disconnectRedis: async () => undefined,
}));

vi.mock(
  "@/modules/connects/repositories/connects.repository.js",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/modules/connects/repositories/connects.repository.js")
      >();
    return {
      ...original,
      creditConnects: async (
        ...args: Parameters<typeof original.creditConnects>
      ) => {
        await mocks.beforeCredit?.();
        return original.creditConnects(...args);
      },
    };
  },
);

import { db, pool } from "@/database/client.js";
import {
  accounts,
  agency_metadata,
  connects,
  connects_history,
  connects_purchase_history,
  freelancer_metadata,
} from "@/test/support/tables.js";
import { assertTestDatabase } from "@/test/setup/assert-test-database.js";
import {
  STRIPE_EVENT_INBOX_MODES,
  deleteStripeEventRows,
  resetStripeEventInboxMode,
  setStripeEventInboxMode,
  stripeEventRows,
  testStripeEventId,
} from "@/test/support/stripe-event-inbox.js";

const { connectsWebhook } =
  await import("@/modules/connects/controllers/connects.controller.js");
const { errorHandler } = await import("@/middleware/error/error.middleware.js");
const { CONNECTS_PLANS } =
  await import("@/modules/connects/constants/connects.constants.js");

const PREFIX = "connects-inbox-it-";
const EVENT_PREFIX = "connects_inbox_it_";
const [PLAN] = Object.keys(CONNECTS_PLANS).map(Number) as [number];

const app = express();
app.use((req, _res, next) => {
  req.logger = {
    warn: async () => undefined,
    info: async () => undefined,
    error: async () => undefined,
  } as unknown as typeof req.logger;
  next();
});
app.post("/webhook", express.raw({ type: "*/*" }), connectsWebhook);
app.use(errorHandler);

interface Delivery {
  eventId: string;
  sessionId: string;
  paymentIntent: string;
  metadata: Record<string, string>;
}

const newDelivery = (metadata: Record<string, string>): Delivery => ({
  eventId: testStripeEventId(EVENT_PREFIX),
  sessionId: `cs_${randomUUID()}`,
  paymentIntent: `pi_${randomUUID()}`,
  metadata,
});

const deliver = ({ eventId, sessionId, paymentIntent, metadata }: Delivery) => {
  mocks.constructEvent.mockReturnValue({
    id: eventId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        payment_status: "paid",
        payment_intent: paymentIntent,
        amount_total: CONNECTS_PLANS[PLAN as keyof typeof CONNECTS_PLANS],
        metadata: { purchasedConnects: String(PLAN), ...metadata },
      },
    },
  });
  return request(app)
    .post("/webhook")
    .set("content-type", "application/json")
    .set("stripe-signature", "good")
    .send("{}");
};

const seedFreelancer = async () => {
  const authId = `${PREFIX}${randomUUID()}`;
  await db.insert(freelancer_metadata).values({
    auth_id: authId,
    professional_title: "Developer",
    professional_description: "Connects inbox test",
    hourly_rate_cents: 5000,
    country: "US",
    city: "Austin",
    weekly_availability: "30+ hours",
    experience_level: "INTERMEDIATE",
    skills: ["TypeScript"],
    languages: [{ language: "English", proficiency: "Fluent" }],
  });
  return authId;
};

const seedAgency = async () => {
  const ownerId = `${PREFIX}${randomUUID()}`;
  await db.insert(accounts).values({
    auth_id: ownerId,
    email: `${ownerId}@example.test`,
    display_name: "Agency Owner",
    role: "FREELANCER",
    created_at: new Date(),
    updated_at: new Date(),
  });
  const [agency] = await db
    .insert(agency_metadata)
    .values({
      owner_id: ownerId,
      name: `${PREFIX}agency-${randomUUID()}`,
      size: "1-10",
      specialty: "testing",
      overview: "connects inbox agency",
    })
    .returning({ id: agency_metadata.id });
  return agency!.id;
};

const purchasesFor = (sessionId: string) =>
  db
    .select({ id: connects_purchase_history.id })
    .from(connects_purchase_history)
    .where(eq(connects_purchase_history.payment_id, sessionId));

const historyFor = (freelancerId: string) =>
  db
    .select({ id: connects_history.id })
    .from(connects_history)
    .innerJoin(connects, eq(connects.id, connects_history.connects_id))
    .where(eq(connects.freelancer_id, freelancerId));

const loggedEvents = () =>
  [
    ...mocks.loggerInfo.mock.calls,
    ...mocks.loggerWarn.mock.calls,
    ...mocks.loggerError.mock.calls,
  ].map((call) => (call[0] as { eventName: string }).eventName);

const purge = async () => {
  const like = `${PREFIX}%`;
  await pool.query("delete from connects where freelancer_id like $1", [like]);
  await pool.query("delete from freelancer_metadata where auth_id like $1", [
    like,
  ]);
  await pool.query("delete from agency_metadata where owner_id like $1", [
    like,
  ]);
  await pool.query("delete from accounts where auth_id like $1", [like]);
  await deleteStripeEventRows(EVENT_PREFIX);
};

beforeAll(async () => {
  assertTestDatabase(process.env.DATABASE_URL, process.env.POSTGRES_DB);
  await purge();
});

afterAll(async () => {
  resetStripeEventInboxMode();
  await purge();
  await pool.end();
});

beforeEach(() => {
  mocks.store.clear();
  mocks.beforeCredit = null;
  mocks.constructEvent.mockReset();
  mocks.refundsCreate.mockReset();
  mocks.refundsCreate.mockResolvedValue({ id: "re_1", status: "succeeded" });
  mocks.sessionsRetrieve.mockReset();
  for (const log of [mocks.loggerInfo, mocks.loggerWarn, mocks.loggerError]) {
    log.mockReset();
    log.mockResolvedValue(undefined);
  }
});

afterEach(() => {
  resetStripeEventInboxMode();
});

describe.each(STRIPE_EVENT_INBOX_MODES)(
  "connects webhook with STRIPE_EVENT_INBOX=%s",
  (mode) => {
    it("credits once across a redelivery of the same event", async () => {
      setStripeEventInboxMode(mode);
      const freelancerId = await seedFreelancer();
      const delivery = newDelivery({ freelancerId });

      const first = await deliver(delivery);
      const second = await deliver(delivery);

      expect([first.status, second.status]).toEqual([200, 200]);
      expect(await purchasesFor(delivery.sessionId)).toHaveLength(1);
      expect(await historyFor(freelancerId)).toHaveLength(1);
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(await stripeEventRows([delivery.eventId])).toEqual(
        mode === "off"
          ? []
          : [
              {
                endpoint: "CONNECTS",
                event_id: delivery.eventId,
                type: "checkout.session.completed",
                status: "PROCESSED",
                attempts: 1,
                processed: true,
                last_error: null,
              },
            ],
      );
      expect(loggedEvents().includes("stripe.event.dedupe_hit")).toBe(
        mode !== "off",
      );
    });
  },
);

describe("parked defect: redelivery of a credited session after the owner was cascade-deleted", () => {
  const creditThenDeleteFreelancer = async () => {
    const freelancerId = await seedFreelancer();
    const delivery = newDelivery({ freelancerId });
    expect((await deliver(delivery)).status).toBe(200);
    expect(await purchasesFor(delivery.sessionId)).toHaveLength(1);
    await db
      .delete(freelancer_metadata)
      .where(eq(freelancer_metadata.auth_id, freelancerId));
    expect(await purchasesFor(delivery.sessionId)).toEqual([]);
    return delivery;
  };

  it("on: answers 200 and never refunds", async () => {
    setStripeEventInboxMode("on");
    const delivery = await creditThenDeleteFreelancer();

    const redelivered = await deliver(delivery);

    expect(redelivered.status).toBe(200);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(loggedEvents()).not.toContain("payment.unfulfillable");
    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "stripe.event.dedupe_hit",
        attributes: expect.objectContaining({
          "stripe.event_id": delivery.eventId,
          "stripe_event.mode": "on",
          "stripe_event.outcome": "processed",
        }),
      }),
    );
  });

  it("on: never refunds an agency purchase after the agency was deleted", async () => {
    setStripeEventInboxMode("on");
    const agencyId = await seedAgency();
    const delivery = newDelivery({ agencyId });
    expect((await deliver(delivery)).status).toBe(200);
    await db.delete(agency_metadata).where(eq(agency_metadata.id, agencyId));

    const redelivered = await deliver(delivery);

    expect(redelivered.status).toBe(200);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it.each(["off", "shadow"] as const)(
    "%s: keeps today's handling and refunds",
    async (mode) => {
      setStripeEventInboxMode(mode);
      const delivery = await creditThenDeleteFreelancer();

      const redelivered = await deliver(delivery);

      expect(redelivered.status).toBe(200);
      expect(mocks.refundsCreate).toHaveBeenCalledExactlyOnceWith(
        { payment_intent: delivery.paymentIntent, reason: "duplicate" },
        {
          idempotencyKey: `refund:${delivery.paymentIntent}:duplicate:connects`,
        },
      );
      expect(loggedEvents().includes("stripe.event.dedupe_hit")).toBe(
        mode === "shadow",
      );
    },
  );

  it("on: a new event for the same deleted owner is still refunded", async () => {
    setStripeEventInboxMode("on");
    const delivery = newDelivery({ freelancerId: `${PREFIX}${randomUUID()}` });

    const response = await deliver(delivery);

    expect(response.status).toBe(200);
    expect(mocks.refundsCreate).toHaveBeenCalledExactlyOnceWith(
      { payment_intent: delivery.paymentIntent, reason: "duplicate" },
      { idempotencyKey: `refund:${delivery.paymentIntent}:duplicate:connects` },
    );
    expect(await stripeEventRows([delivery.eventId])).toMatchObject([
      { status: "PROCESSED" },
    ]);
  });
});

describe("connects webhook with STRIPE_EVENT_INBOX=on", () => {
  it("rejects a bad signature with 400 before writing any inbox row", async () => {
    setStripeEventInboxMode("on");
    const countRows = async () =>
      (
        await pool.query(
          "select count(*)::int as c from stripe_events where event_id like $1",
          [`evt_${EVENT_PREFIX}%`],
        )
      ).rows[0].c as number;
    const before = await countRows();
    mocks.constructEvent.mockImplementation(() => {
      throw new Error("No signatures found matching the expected signature");
    });

    const response = await request(app)
      .post("/webhook")
      .set("content-type", "application/json")
      .set("stripe-signature", "bad")
      .send("{}");

    expect(response.status).toBe(400);
    expect(await countRows()).toBe(before);
    expect(loggedEvents()).not.toContain("stripe.event.dedupe_hit");
  });

  it("records a transient credit failure and credits on the redelivery", async () => {
    setStripeEventInboxMode("on");
    const freelancerId = await seedFreelancer();
    const delivery = newDelivery({ freelancerId });
    mocks.beforeCredit = async () => {
      mocks.beforeCredit = null;
      throw Object.assign(new Error("connection reset"), {
        code: "ECONNRESET",
      });
    };

    const failed = await deliver(delivery);
    expect(failed.status).toBe(500);
    expect(await stripeEventRows([delivery.eventId])).toMatchObject([
      { status: "FAILED", last_error: "ECONNRESET" },
    ]);
    expect(await purchasesFor(delivery.sessionId)).toEqual([]);

    const retried = await deliver(delivery);

    expect(retried.status).toBe(200);
    expect(await purchasesFor(delivery.sessionId)).toHaveLength(1);
    expect(await stripeEventRows([delivery.eventId])).toMatchObject([
      { status: "PROCESSED", attempts: 2 },
    ]);
  });

  it("rolls the credit back when the claim was taken over before the mark", async () => {
    setStripeEventInboxMode("on");
    const freelancerId = await seedFreelancer();
    const delivery = newDelivery({ freelancerId });
    mocks.beforeCredit = async () => {
      mocks.beforeCredit = null;
      await pool.query(
        "update stripe_events set attempts = attempts + 1 where event_id = $1",
        [delivery.eventId],
      );
    };

    const response = await deliver(delivery);

    expect(response.status).toBe(500);
    expect(await purchasesFor(delivery.sessionId)).toEqual([]);
    expect(await historyFor(freelancerId)).toEqual([]);
    expect(loggedEvents()).toContain("stripe.event.claim_lost");
  });
});
