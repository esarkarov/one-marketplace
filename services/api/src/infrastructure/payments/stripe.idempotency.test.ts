import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  customersCreate: vi.fn(),
  sessionsCreate: vi.fn(),
  accountsCreate: vi.fn(),
}));

vi.mock("./stripe.client.js", () => ({
  stripe: {
    customers: { create: hoisted.customersCreate },
    checkout: { sessions: { create: hoisted.sessionsCreate } },
    v2: { core: { accounts: { create: hoisted.accountsCreate } } },
  },
}));

const {
  checkoutIdempotencyKey,
  connectAccountIdempotencyKey,
  createCheckoutSession,
  createConnectAccount,
  createStripeCustomer,
  customerIdempotencyKey,
  stripeIdempotencyWindow,
  stripeParamsDigest,
} = await import("@/infrastructure/payments/stripe.idempotency.js");

const WINDOW_MS = 10 * 60_000;

const customer = {
  email: "a@example.test",
  metadata: { accountId: "acc_1", role: "CLIENT" },
};

const session = {
  mode: "payment" as const,
  customer: "cus_1",
  line_items: [
    {
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: 1500,
        product_data: { name: "M1" },
      },
    },
  ],
  metadata: { milestoneId: "m1", requirements: "" },
};

const connectAccount = {
  contact_email: "a@example.test",
  dashboard: "express" as const,
  identity: { country: "us" },
  include: ["requirements" as const],
};

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.accountsCreate.mockResolvedValue({ id: "acct_1" });
  hoisted.customersCreate.mockResolvedValue({ id: "cus_1" });
  hoisted.sessionsCreate.mockResolvedValue({ url: "https://x.test" });
});

describe("stripeParamsDigest", () => {
  it("ignores key order and undefined fields", () => {
    expect(stripeParamsDigest({ a: 1, b: { c: 2, d: 3 } })).toBe(
      stripeParamsDigest({ b: { d: 3, c: 2 }, a: 1, e: undefined }),
    );
  });

  it("changes when any value changes, including nested and array values", () => {
    const base = stripeParamsDigest(session);
    const priced = structuredClone(session);
    priced.line_items[0]!.price_data.unit_amount = 1501;
    const noted = {
      ...session,
      metadata: { ...session.metadata, requirements: "x" },
    };
    expect(stripeParamsDigest(priced)).not.toBe(base);
    expect(stripeParamsDigest(noted)).not.toBe(base);
    expect(stripeParamsDigest(["a", "b"])).not.toBe(
      stripeParamsDigest(["b", "a"]),
    );
  });

  it("is 32 hex characters", () => {
    expect(stripeParamsDigest(session)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("stripeIdempotencyWindow", () => {
  it("is the same through one 10 minute window and ends at its boundary", () => {
    const start = 2_000_000 * WINDOW_MS;
    const first = stripeIdempotencyWindow(start);
    const last = stripeIdempotencyWindow(start + WINDOW_MS - 1);
    const next = stripeIdempotencyWindow(start + WINDOW_MS);
    expect(last).toEqual(first);
    expect(first.endsAtSeconds).toBe((start + WINDOW_MS) / 1000);
    expect(next.index).toBe(first.index + 1);
  });
});

describe("customerIdempotencyKey", () => {
  const window = stripeIdempotencyWindow(2_000_000 * WINDOW_MS);
  const nextWindow = stripeIdempotencyWindow(2_000_001 * WINDOW_MS);

  it("is the same for the same account, window and parameters", () => {
    expect(customerIdempotencyKey("acc_1", window, customer)).toBe(
      customerIdempotencyKey("acc_1", window, structuredClone(customer)),
    );
    expect(customerIdempotencyKey("acc_1", window, customer)).toMatch(
      /^customer:acc_1:2000000:[0-9a-f]{32}$/,
    );
  });

  it("differs for another account, email or window, so a saved Stripe failure is not replayed for 24 hours", () => {
    const key = customerIdempotencyKey("acc_1", window, customer);
    expect(customerIdempotencyKey("acc_2", window, customer)).not.toBe(key);
    expect(
      customerIdempotencyKey("acc_1", window, {
        ...customer,
        email: "b@example.test",
      }),
    ).not.toBe(key);
    expect(customerIdempotencyKey("acc_1", nextWindow, customer)).not.toBe(key);
  });
});

describe("connectAccountIdempotencyKey", () => {
  const window = stripeIdempotencyWindow(2_000_000 * WINDOW_MS);
  const nextWindow = stripeIdempotencyWindow(2_000_001 * WINDOW_MS);
  const owner = ["freelancer", "5f0b8a52-3a3c-4d0e-9a51-0c3b2f6e7d10"];

  it("is the same for the same owner, window and parameters", () => {
    expect(connectAccountIdempotencyKey(owner, window, connectAccount)).toBe(
      connectAccountIdempotencyKey(
        [...owner],
        window,
        structuredClone(connectAccount),
      ),
    );
    expect(connectAccountIdempotencyKey(owner, window, connectAccount)).toMatch(
      /^connect-account:freelancer:5f0b8a52-3a3c-4d0e-9a51-0c3b2f6e7d10:2000000:[0-9a-f]{32}$/,
    );
  });

  it("differs for another owner, owner type, parameter or window", () => {
    const key = connectAccountIdempotencyKey(owner, window, connectAccount);
    expect(
      connectAccountIdempotencyKey(
        ["freelancer", "6f0b8a52-3a3c-4d0e-9a51-0c3b2f6e7d10"],
        window,
        connectAccount,
      ),
    ).not.toBe(key);
    expect(
      connectAccountIdempotencyKey(
        ["agency", owner[1]!],
        window,
        connectAccount,
      ),
    ).not.toBe(key);
    expect(
      connectAccountIdempotencyKey(owner, window, {
        ...connectAccount,
        identity: { country: "de" },
      }),
    ).not.toBe(key);
    expect(
      connectAccountIdempotencyKey(owner, nextWindow, connectAccount),
    ).not.toBe(key);
  });
});

describe("checkoutIdempotencyKey", () => {
  const window = stripeIdempotencyWindow(2_000_000 * WINDOW_MS);
  const nextWindow = stripeIdempotencyWindow(2_000_001 * WINDOW_MS);

  it("is the same for the same identity, window and parameters", () => {
    expect(checkoutIdempotencyKey(["milestone", "m1"], window, session)).toBe(
      checkoutIdempotencyKey(
        ["milestone", "m1"],
        window,
        structuredClone(session),
      ),
    );
  });

  it("differs for another identity, window or parameter set", () => {
    const key = checkoutIdempotencyKey(["milestone", "m1"], window, session);
    expect(
      checkoutIdempotencyKey(["milestone", "m2"], window, session),
    ).not.toBe(key);
    expect(
      checkoutIdempotencyKey(["contract-offer", "m1"], window, session),
    ).not.toBe(key);
    expect(
      checkoutIdempotencyKey(["milestone", "m1"], nextWindow, session),
    ).not.toBe(key);
    expect(
      checkoutIdempotencyKey(["milestone", "m1"], window, {
        ...session,
        customer: "cus_2",
      }),
    ).not.toBe(key);
  });

  it("stays well under the 255 character limit Stripe allows", () => {
    expect(
      checkoutIdempotencyKey(
        ["agency-connects", "5f0b8a52-3a3c-4d0e-9a51-0c3b2f6e7d10", "80"],
        window,
        session,
      ).length,
    ).toBeLessThan(255);
  });
});

describe("create wrappers", () => {
  it("passes the derived customer key for the current window as the request option", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2_000_000 * WINDOW_MS + 1234);
    try {
      await createStripeCustomer("acc_1", customer);
      vi.setSystemTime(2_000_001 * WINDOW_MS);
      await createStripeCustomer("acc_1", customer);

      expect(hoisted.customersCreate).toHaveBeenNthCalledWith(1, customer, {
        idempotencyKey: customerIdempotencyKey(
          "acc_1",
          firstWindow(),
          customer,
        ),
      });
      const keys = hoisted.customersCreate.mock.calls.map(
        ([, options]) => (options as { idempotencyKey: string }).idempotencyKey,
      );
      expect(keys[1]).not.toBe(keys[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes the derived Connect account key for the current window as the request option", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2_000_000 * WINDOW_MS + 1234);
    try {
      await createConnectAccount(["agency", "ag_1"], connectAccount);
      await createConnectAccount(["agency", "ag_1"], connectAccount);
      vi.setSystemTime(2_000_001 * WINDOW_MS);
      await createConnectAccount(["agency", "ag_1"], connectAccount);

      expect(hoisted.accountsCreate).toHaveBeenNthCalledWith(
        1,
        connectAccount,
        {
          idempotencyKey: connectAccountIdempotencyKey(
            ["agency", "ag_1"],
            firstWindow(),
            connectAccount,
          ),
        },
      );
      const keys = hoisted.accountsCreate.mock.calls.map(
        ([, options]) => (options as { idempotencyKey: string }).idempotencyKey,
      );
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds the session from the current window and keys it with the same window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2_000_000 * WINDOW_MS + 1234);
    try {
      const build = vi.fn((w: { endsAtSeconds: number }) => ({
        ...session,
        expires_at: w.endsAtSeconds + 35 * 60,
      }));

      await createCheckoutSession(["milestone", "m1"], build);

      const params = build.mock.results[0]!.value;
      expect(build).toHaveBeenCalledWith(firstWindow());
      expect(hoisted.sessionsCreate).toHaveBeenCalledWith(params, {
        idempotencyKey: checkoutIdempotencyKey(
          ["milestone", "m1"],
          firstWindow(),
          params,
        ),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

const firstWindow = () => stripeIdempotencyWindow(2_000_000 * WINDOW_MS);
