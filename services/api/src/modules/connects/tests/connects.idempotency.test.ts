import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WINDOW_MS = 10 * 60_000;
const MID_WINDOW = 2_000_000 * WINDOW_MS + WINDOW_MS / 2;

const hoisted = vi.hoisted(() => ({
  customersCreate: vi.fn(),
  sessionsCreate: vi.fn(),
  findCheckoutAccount: vi.fn(),
  findFreelancerProfileAuthId: vi.fn(),
  countConnectsPurchases: vi.fn(),
  setStripeCustomerId: vi.fn(),
}));

vi.mock("@/config/env.js", () => ({
  env: {
    stripeSecretKey: "sk_stripe_test",
    freelancerDashboard: "http://freelancer.test",
    agencyDashboard: "http://agency.test",
  },
}));
vi.mock("@/database/client.js", () => ({ db: { name: "db" } }));
vi.mock("@/infrastructure/payments/stripe.client.js", () => ({
  stripe: {
    customers: { create: hoisted.customersCreate },
    checkout: { sessions: { create: hoisted.sessionsCreate } },
  },
}));
vi.mock("@/modules/auth/index.js", () => ({
  setStripeCustomerId: hoisted.setStripeCustomerId,
}));
vi.mock(
  "@/modules/connects/repositories/connects.repository.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/modules/connects/repositories/connects.repository.js")
    >()),
    findCheckoutAccount: hoisted.findCheckoutAccount,
    findFreelancerProfileAuthId: hoisted.findFreelancerProfileAuthId,
    countConnectsPurchases: hoisted.countConnectsPurchases,
  }),
);

const { createAgencyConnectsCheckout, createConnectsCheckout } =
  await import("@/modules/connects/services/connects.service.js");

const keyOf = (mock: typeof hoisted.sessionsCreate, call: number): string =>
  (mock.mock.calls[call]?.[1] as { idempotencyKey: string }).idempotencyKey;

const sessionKey = (call: number) => keyOf(hoisted.sessionsCreate, call);
const customerKey = (call: number) => keyOf(hoisted.customersCreate, call);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MID_WINDOW);
  hoisted.findCheckoutAccount.mockImplementation(
    async (_db: unknown, id: string) => ({
      email: `${id}@example.test`,
      stripe_customer_id: null,
    }),
  );
  hoisted.findFreelancerProfileAuthId.mockResolvedValue("profile");
  hoisted.countConnectsPurchases.mockResolvedValue(3);
  hoisted.customersCreate.mockImplementation(async () => ({ id: "cus_1" }));
  hoisted.sessionsCreate.mockImplementation(async () => ({
    url: "https://checkout.test/session",
  }));
  hoisted.setStripeCustomerId.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("freelancer Connects checkout idempotency keys", () => {
  it("sends the same customer and session keys when the same purchase is repeated", async () => {
    await createConnectsCheckout("user_a", 20);
    await createConnectsCheckout("user_a", 20);

    expect(sessionKey(0)).toMatch(
      /^checkout:connects:user_a:20:3:\d+:[0-9a-f]{32}$/,
    );
    expect(sessionKey(1)).toBe(sessionKey(0));
    expect(customerKey(0)).toMatch(/^customer:user_a:\d+:[0-9a-f]{32}$/);
    expect(customerKey(1)).toBe(customerKey(0));
  });

  it("sends different session keys for another plan, another freelancer or the next window", async () => {
    await createConnectsCheckout("user_a", 20);
    await createConnectsCheckout("user_a", 40);
    await createConnectsCheckout("user_b", 20);
    vi.setSystemTime(MID_WINDOW + WINDOW_MS);
    await createConnectsCheckout("user_a", 20);

    const keys = [0, 1, 2, 3].map(sessionKey);
    expect(new Set(keys).size).toBe(4);
    expect(customerKey(2)).not.toBe(customerKey(0));
  });

  it("moves to a new session key once a purchase is credited, so a second purchase of the same plan is not blocked", async () => {
    await createConnectsCheckout("user_a", 20);
    hoisted.countConnectsPurchases.mockResolvedValue(4);
    await createConnectsCheckout("user_a", 20);

    expect(sessionKey(1)).not.toBe(sessionKey(0));
    expect(hoisted.countConnectsPurchases).toHaveBeenCalledWith(
      { name: "db" },
      { freelancerId: "user_a" },
    );
  });

  it("does not create a customer when one is stored and keeps the session key", async () => {
    await createConnectsCheckout("user_a", 20);
    hoisted.findCheckoutAccount.mockResolvedValue({
      email: "user_a@example.test",
      stripe_customer_id: "cus_1",
    });

    await createConnectsCheckout("user_a", 20);

    expect(hoisted.customersCreate).toHaveBeenCalledTimes(1);
    expect(sessionKey(1)).toBe(sessionKey(0));
  });
});

describe("agency Connects checkout idempotency keys", () => {
  const AGENCY_A = "5f0b8a52-3a3c-4d0e-9a51-0c3b2f6e7d10";
  const AGENCY_B = "6a1c9b63-4b4d-4e1f-8b62-1d4c3a7f8e21";

  it("sends the same keys when the same agency purchase is repeated", async () => {
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 80);
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 80);

    expect(sessionKey(0)).toMatch(
      new RegExp(
        `^checkout:agency-connects:${AGENCY_A}:80:3:\\d+:[0-9a-f]{32}$`,
      ),
    );
    expect(sessionKey(1)).toBe(sessionKey(0));
    expect(customerKey(1)).toBe(customerKey(0));
  });

  it("sends different session keys for another plan, another agency or the next window", async () => {
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 80);
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 40);
    await createAgencyConnectsCheckout("owner_b", AGENCY_B, 80);
    vi.setSystemTime(MID_WINDOW + WINDOW_MS);
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 80);

    expect(new Set([0, 1, 2, 3].map(sessionKey)).size).toBe(4);
  });

  it("moves to a new session key once an agency purchase is credited", async () => {
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 80);
    hoisted.countConnectsPurchases.mockResolvedValue(4);
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 80);

    expect(sessionKey(1)).not.toBe(sessionKey(0));
    expect(hoisted.countConnectsPurchases).toHaveBeenCalledWith(
      { name: "db" },
      { agencyId: AGENCY_A },
    );
  });

  it("never shares a session key with the freelancer checkout of the same plan", async () => {
    await createConnectsCheckout(AGENCY_A, 20);
    await createAgencyConnectsCheckout("owner_a", AGENCY_A, 20);

    expect(sessionKey(1)).not.toBe(sessionKey(0));
  });
});
