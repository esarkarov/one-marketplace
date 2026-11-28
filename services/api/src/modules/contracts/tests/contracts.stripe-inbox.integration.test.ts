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
  constructEvent: vi.fn(),
  refundsCreate: vi.fn(),
  sessionsRetrieve: vi.fn(),
  emitConversationUpdate: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
  beforeNotice: null as (() => Promise<void>) | null,
}));

vi.mock("@/config/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/env.js")>();
  return {
    ...original,
    env: { ...original.env, stripeWebhookSecret: "whsec_contracts" },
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

vi.mock("@/modules/messaging/messaging.socket.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/modules/messaging/messaging.socket.js")
  >()),
  emitConversationUpdate: mocks.emitConversationUpdate,
}));

vi.mock("@/modules/notification-store/index.js", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/modules/notification-store/index.js")
    >();
  return {
    ...original,
    insertNotification: async (
      ...args: Parameters<typeof original.insertNotification>
    ) => {
      await mocks.beforeNotice?.();
      return original.insertNotification(...args);
    },
  };
});

import { db, pool } from "@/database/client.js";
import {
  accounts,
  contract_milestones,
  contracts,
  conversation_participants,
  conversations,
  job_posts,
  proposals,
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

const { contractWebhook } =
  await import("@/modules/contracts/controllers/contracts.controller.js");
const { errorHandler } = await import("@/middleware/error/error.middleware.js");

const PREFIX = "contracts-inbox-it-";
const EVENT_PREFIX = "contracts_inbox_it_";
const AMOUNT = 20000;

const app = express();
app.use((req, _res, next) => {
  req.logger = {
    warn: async () => undefined,
    info: async () => undefined,
    error: async () => undefined,
  } as unknown as typeof req.logger;
  next();
});
app.post("/webhook", express.raw({ type: "*/*" }), contractWebhook);
app.use(errorHandler);

const insertAccount = async (role: "CLIENT" | "FREELANCER") => {
  const authId = `${PREFIX}${randomUUID()}`;
  await db.insert(accounts).values({
    auth_id: authId,
    email: `${authId}@example.test`,
    display_name: "Test User",
    role,
    created_at: new Date(),
    updated_at: new Date(),
  });
  return authId;
};

const seed = async (withPendingContract: boolean) => {
  const clientId = await insertAccount("CLIENT");
  const ownerId = await insertAccount("FREELANCER");
  const customerId = `cus_it_${randomUUID()}`;
  await db
    .update(accounts)
    .set({ stripe_customer_id: customerId })
    .where(eq(accounts.auth_id, clientId));
  const [job] = await db
    .insert(job_posts)
    .values({
      client_id: clientId,
      title: "Inbox job",
      description: "Stripe inbox job",
      expertise_level: "INTERMEDIATE",
      expected_duration: "1 week",
      total_budget_cents: AMOUNT,
      status: "PUBLISHED",
      milestones: [
        {
          id: randomUUID(),
          title: "Inbox milestone",
          budgetCents: AMOUNT,
          dueDate: "2030-01-01",
        },
      ],
    })
    .returning({ id: job_posts.id });
  const [proposal] = await db
    .insert(proposals)
    .values({
      job_id: job!.id,
      sender_id: ownerId,
      sender_type: "FREELANCER",
      cover_letter: "inbox",
      bid_amount_cents: AMOUNT,
      duration: "1 week",
      status: "INTERVIEWED",
    })
    .returning({ id: proposals.id });
  const [conversation] = await db
    .insert(conversations)
    .values({
      proposal_id: proposal!.id,
      job_id: job!.id,
      context_key: `${PREFIX}${randomUUID()}`,
    })
    .returning({ id: conversations.id });
  await db.insert(conversation_participants).values([
    {
      conversation_id: conversation!.id,
      account_id: clientId,
      participant_type: "CLIENT",
    },
    {
      conversation_id: conversation!.id,
      account_id: ownerId,
      participant_type: "FREELANCER",
    },
  ]);

  let contractId: string | null = null;
  let milestoneId: string | null = null;
  if (withPendingContract) {
    const [contract] = await db
      .insert(contracts)
      .values({
        proposal_id: proposal!.id,
        job_id: job!.id,
        client_id: clientId,
        freelancer_id: ownerId,
        agency_id: null,
        title: "Inbox contract",
        total_amount_cents: AMOUNT,
        status: "ACTIVE",
        started_at: new Date(),
      })
      .returning({ id: contracts.id });
    contractId = contract!.id;
    const [milestone] = await db
      .insert(contract_milestones)
      .values({
        contract_id: contractId,
        title: "Inbox milestone",
        amount_cents: AMOUNT,
        due_date: "2030-01-01",
        position: 0,
        status: "PENDING",
      })
      .returning({ id: contract_milestones.id });
    milestoneId = milestone!.id;
  }

  return {
    clientId,
    customerId,
    jobId: job!.id,
    proposalId: proposal!.id,
    contractId,
    milestoneId,
  };
};

type Fixture = Awaited<ReturnType<typeof seed>>;

interface Delivery {
  eventId: string;
  sessionId: string;
  paymentIntent: string;
  metadata: Record<string, string>;
  customerId: string;
}

const offerDelivery = (fixture: Fixture): Delivery => ({
  eventId: testStripeEventId(EVENT_PREFIX),
  sessionId: `cs_it_${randomUUID()}`,
  paymentIntent: `pi_it_${randomUUID()}`,
  customerId: fixture.customerId,
  metadata: {
    paymentType: "CONTRACT_MILESTONE",
    proposalId: fixture.proposalId,
    clientId: fixture.clientId,
  },
});

const fundingDelivery = (fixture: Fixture): Delivery => ({
  eventId: testStripeEventId(EVENT_PREFIX),
  sessionId: `cs_it_${randomUUID()}`,
  paymentIntent: `pi_it_${randomUUID()}`,
  customerId: fixture.customerId,
  metadata: {
    paymentType: "CONTRACT_MILESTONE_FUNDING",
    contractId: fixture.contractId!,
    milestoneId: fixture.milestoneId!,
    clientId: fixture.clientId,
  },
});

const deliver = (delivery: Delivery) => {
  mocks.constructEvent.mockReturnValue({
    id: delivery.eventId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: delivery.sessionId,
        payment_status: "paid",
        payment_intent: delivery.paymentIntent,
        customer: delivery.customerId,
        currency: "usd",
        amount_total: AMOUNT,
        metadata: delivery.metadata,
      },
    },
  });
  return request(app)
    .post("/webhook")
    .set("content-type", "application/json")
    .set("stripe-signature", "good")
    .send("{}");
};

const contractCount = async (fixture: Fixture) =>
  (
    await pool.query(
      "select count(*)::int as c from contracts where proposal_id = $1",
      [fixture.proposalId],
    )
  ).rows[0].c as number;

const jobStatus = async (fixture: Fixture) =>
  (
    await pool.query("select status from job_posts where id = $1", [
      fixture.jobId,
    ])
  ).rows[0].status as string;

const fundedAt = async (fixture: Fixture) =>
  (
    await pool.query(
      "select funded_at from contract_milestones where id = $1",
      [fixture.milestoneId],
    )
  ).rows[0].funded_at as Date | null;

const loggedEvents = () =>
  [
    ...mocks.loggerInfo.mock.calls,
    ...mocks.loggerWarn.mock.calls,
    ...mocks.loggerError.mock.calls,
  ].map((call) => (call[0] as { eventName: string }).eventName);

const bumpAttempts = (eventId: string) => async () => {
  mocks.beforeNotice = null;
  await pool.query(
    "update stripe_events set attempts = attempts + 1 where event_id = $1",
    [eventId],
  );
};

const purge = async () => {
  const like = `${PREFIX}%`;
  await pool.query("delete from conversations where context_key like $1", [
    like,
  ]);
  await pool.query("delete from contracts where client_id like $1", [like]);
  await pool.query(
    "delete from proposals where job_id in (select id from job_posts where client_id like $1)",
    [like],
  );
  await pool.query("delete from job_posts where client_id like $1", [like]);
  await pool.query("delete from notifications where recipient_id like $1", [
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
  mocks.beforeNotice = null;
  mocks.constructEvent.mockReset();
  mocks.refundsCreate.mockReset();
  mocks.refundsCreate.mockResolvedValue({ id: "re_it", status: "succeeded" });
  mocks.sessionsRetrieve.mockReset();
  mocks.emitConversationUpdate.mockReset();
  mocks.emitConversationUpdate.mockResolvedValue(undefined);
  for (const log of [mocks.loggerInfo, mocks.loggerWarn, mocks.loggerError]) {
    log.mockReset();
    log.mockResolvedValue(undefined);
  }
});

afterEach(() => {
  resetStripeEventInboxMode();
});

describe.each(STRIPE_EVENT_INBOX_MODES)(
  "contract webhook with STRIPE_EVENT_INBOX=%s",
  (mode) => {
    const expectedRows = (eventId: string) =>
      mode === "off"
        ? []
        : [
            expect.objectContaining({
              endpoint: "CONTRACTS",
              event_id: eventId,
              status: "PROCESSED",
              attempts: 1,
            }),
          ];

    it("creates one contract across a redelivery of the offer event and never refunds", async () => {
      setStripeEventInboxMode(mode);
      const fixture = await seed(false);
      const delivery = offerDelivery(fixture);

      const first = await deliver(delivery);
      const second = await deliver(delivery);

      expect([first.status, second.status]).toEqual([200, 200]);
      expect(await contractCount(fixture)).toBe(1);
      expect(await jobStatus(fixture)).toBe("HIRED");
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(await stripeEventRows([delivery.eventId])).toEqual(
        expectedRows(delivery.eventId),
      );
    });

    it("funds the milestone once across a redelivery and never refunds", async () => {
      setStripeEventInboxMode(mode);
      const fixture = await seed(true);
      const delivery = fundingDelivery(fixture);

      const first = await deliver(delivery);
      const second = await deliver(delivery);

      expect([first.status, second.status]).toEqual([200, 200]);
      expect(await fundedAt(fixture)).toBeInstanceOf(Date);
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(await stripeEventRows([delivery.eventId])).toEqual(
        expectedRows(delivery.eventId),
      );
    });

    it("refunds a second paid session for the same proposal with the same key", async () => {
      setStripeEventInboxMode(mode);
      const fixture = await seed(false);
      expect((await deliver(offerDelivery(fixture))).status).toBe(200);
      const duplicate = offerDelivery(fixture);

      const response = await deliver(duplicate);

      expect(response.status).toBe(200);
      expect(mocks.refundsCreate).toHaveBeenCalledExactlyOnceWith(
        { payment_intent: duplicate.paymentIntent, reason: "duplicate" },
        { idempotencyKey: `refund:${duplicate.paymentIntent}:duplicate` },
      );
      expect(await stripeEventRows([duplicate.eventId])).toEqual(
        expectedRows(duplicate.eventId),
      );
    });
  },
);

describe("contract webhook with STRIPE_EVENT_INBOX=on", () => {
  beforeEach(() => {
    setStripeEventInboxMode("on");
  });

  it("rolls the contract back when the claim was taken over before the mark", async () => {
    const fixture = await seed(false);
    const delivery = offerDelivery(fixture);
    mocks.beforeNotice = bumpAttempts(delivery.eventId);

    const response = await deliver(delivery);

    expect(response.status).toBe(500);
    expect(await contractCount(fixture)).toBe(0);
    expect(await jobStatus(fixture)).toBe("PUBLISHED");
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(loggedEvents()).toContain("stripe.event.claim_lost");
  });

  it("rolls the milestone funding back when the claim was taken over before the mark", async () => {
    const fixture = await seed(true);
    const delivery = fundingDelivery(fixture);
    mocks.beforeNotice = bumpAttempts(delivery.eventId);

    const response = await deliver(delivery);

    expect(response.status).toBe(500);
    expect(await fundedAt(fixture)).toBeNull();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it("marks a refund only after it succeeded, so a transient refund failure is retried with the same key", async () => {
    const fixture = await seed(false);
    expect((await deliver(offerDelivery(fixture))).status).toBe(200);
    const duplicate = offerDelivery(fixture);
    mocks.refundsCreate.mockRejectedValueOnce(
      Object.assign(new Error("down"), {
        type: "StripeConnectionError",
        name: "StripeConnectionError",
      }),
    );

    const failed = await deliver(duplicate);
    expect(failed.status).toBe(500);
    expect(await stripeEventRows([duplicate.eventId])).toMatchObject([
      { status: "FAILED", last_error: "StripeConnectionError" },
    ]);

    const retried = await deliver(duplicate);
    const again = await deliver(duplicate);

    expect([retried.status, again.status]).toEqual([200, 200]);
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(2);
    for (const call of [1, 2]) {
      expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
        call,
        { payment_intent: duplicate.paymentIntent, reason: "duplicate" },
        { idempotencyKey: `refund:${duplicate.paymentIntent}:duplicate` },
      );
    }
    expect(await stripeEventRows([duplicate.eventId])).toMatchObject([
      { status: "PROCESSED", attempts: 2 },
    ]);
  });

  it("does not refund a redelivered funding event after its contract was deleted", async () => {
    const fixture = await seed(true);
    const delivery = fundingDelivery(fixture);
    expect((await deliver(delivery)).status).toBe(200);
    await db.delete(contracts).where(eq(contracts.id, fixture.contractId!));

    const redelivered = await deliver(delivery);

    expect(redelivered.status).toBe(200);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it("refunds once and logs the lost claim when the lease is taken over during the refund", async () => {
    const fixture = await seed(false);
    expect((await deliver(offerDelivery(fixture))).status).toBe(200);
    const duplicate = offerDelivery(fixture);
    mocks.refundsCreate.mockImplementationOnce(async () => {
      await pool.query(
        "update stripe_events set attempts = attempts + 1, claimed_at = now() where event_id = $1",
        [duplicate.eventId],
      );
      return { id: "re_it", status: "succeeded" };
    });

    const stale = await deliver(duplicate);
    const during = await deliver(duplicate);

    expect(stale.status).toBe(200);
    expect(during.status).toBe(409);
    expect(mocks.refundsCreate).toHaveBeenCalledExactlyOnceWith(
      { payment_intent: duplicate.paymentIntent, reason: "duplicate" },
      { idempotencyKey: `refund:${duplicate.paymentIntent}:duplicate` },
    );
    expect(loggedEvents()).toContain("stripe.event.claim_lost");
    expect(await stripeEventRows([duplicate.eventId])).toMatchObject([
      { status: "RECEIVED", attempts: 2 },
    ]);
  });

  it("does not refund a redelivered offer event after its contract was deleted", async () => {
    const fixture = await seed(false);
    const delivery = offerDelivery(fixture);
    expect((await deliver(delivery)).status).toBe(200);
    await db
      .delete(contracts)
      .where(eq(contracts.proposal_id, fixture.proposalId));

    const redelivered = await deliver(delivery);

    expect(redelivered.status).toBe(200);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });
});

describe("contract webhook with STRIPE_EVENT_INBOX=off", () => {
  it("refunds a redelivered funding event after its contract was deleted (today's behavior)", async () => {
    setStripeEventInboxMode("off");
    const fixture = await seed(true);
    const delivery = fundingDelivery(fixture);
    expect((await deliver(delivery)).status).toBe(200);
    await db.delete(contracts).where(eq(contracts.id, fixture.contractId!));

    const redelivered = await deliver(delivery);

    expect(redelivered.status).toBe(200);
    expect(mocks.refundsCreate).toHaveBeenCalledOnce();
  });

  it("refunds a redelivered offer event after its contract was deleted (today's behavior)", async () => {
    setStripeEventInboxMode("off");
    const fixture = await seed(false);
    const delivery = offerDelivery(fixture);
    expect((await deliver(delivery)).status).toBe(200);
    await db
      .delete(contracts)
      .where(eq(contracts.proposal_id, fixture.proposalId));

    const redelivered = await deliver(delivery);

    expect(redelivered.status).toBe(200);
    expect(mocks.refundsCreate).toHaveBeenCalledOnce();
  });
});
