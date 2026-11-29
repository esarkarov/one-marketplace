import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
  accountsCreate: vi.fn(),
  accountsRetrieve: vi.fn(),
  accountLinksCreate: vi.fn(),
  loginLink: vi.fn(),
}));

vi.mock("@/config/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/env.js")>();
  return {
    ...original,
    env: {
      ...original.env,
      stripeSecretKey: "sk_test_stripe",
      freelancerDashboard: "http://localhost:3002",
    },
  };
});

vi.mock("@/infrastructure/payments/stripe.client.js", () => ({
  stripe: {
    v2: {
      core: {
        accounts: {
          create: mocks.accountsCreate,
          retrieve: mocks.accountsRetrieve,
        },
        accountLinks: { create: mocks.accountLinksCreate },
      },
    },
    accounts: { createLoginLink: mocks.loginLink },
  },
}));

import { db, pool } from "@/database/client.js";
import { logger } from "@/config/logger.js";
import { accounts } from "@/test/support/tables.js";
import { assertTestDatabase } from "@/test/setup/assert-test-database.js";
import { holdRowLock, raceBlocked } from "@/test/support/lock-holder.js";
import {
  connectAccountIdempotencyKey,
  stripeIdempotencyWindow,
} from "@/infrastructure/payments/stripe.idempotency.js";
import { getFreelancerPayoutManagementUrl } from "@/modules/freelancer/services/freelancer.earnings.service.js";

const PREFIX = "freelancer-connect-it-";
const WINDOW_MS = 10 * 60_000;
const STORE_CONNECT_ACCOUNT =
  'update "accounts" set "stripe_connect_account_id"%';

const insertFreelancer = async (
  stripeConnectAccountId: string | null = null,
) => {
  const authId = `${PREFIX}${randomUUID()}`;
  const [row] = await db
    .insert(accounts)
    .values({
      auth_id: authId,
      email: `${authId}@example.test`,
      role: "FREELANCER",
      stripe_connect_account_id: stripeConnectAccountId,
    })
    .returning({ id: accounts.id });
  return { authId, accountId: row!.id };
};

const storedConnectAccountId = async (authId: string) => {
  const [row] = await db
    .select({ id: accounts.stripe_connect_account_id })
    .from(accounts)
    .where(eq(accounts.auth_id, authId));
  return row?.id ?? null;
};

const createKeys = () =>
  mocks.accountsCreate.mock.calls.map(
    ([, options]) => (options as { idempotencyKey: string }).idempotencyKey,
  );

const purge = () =>
  db.delete(accounts).where(like(accounts.auth_id, `${PREFIX}%`));

beforeAll(async () => {
  assertTestDatabase(process.env.DATABASE_URL, process.env.POSTGRES_DB);
  await purge();
});

afterAll(async () => {
  await purge();
  await pool.end();
});

beforeEach(() => {
  vi.restoreAllMocks();
  mocks.accountsCreate.mockReset();
  mocks.accountsRetrieve.mockReset();
  mocks.accountLinksCreate.mockReset();
  mocks.loginLink.mockReset();
  mocks.accountsCreate.mockImplementation(async () => ({
    id: `acct_${randomUUID()}`,
    requirements: { entries: [] },
  }));
  mocks.accountsRetrieve.mockResolvedValue({ requirements: { entries: [] } });
  mocks.loginLink.mockImplementation(async (id: string) => ({
    url: `https://connect.example.test/login/${id}`,
  }));
});

describe("freelancer Connect account creation", () => {
  it("stores exactly one account when two requests race and both answer with its link", async () => {
    const warn = vi.spyOn(logger, "warn");
    const owner = await insertFreelancer();

    const results = await raceBlocked<string>({
      hold: holdRowLock("accounts", owner.accountId),
      queryPattern: STORE_CONNECT_ACCOUNT,
      starts: [
        () => getFreelancerPayoutManagementUrl(owner.authId),
        () => getFreelancerPayoutManagementUrl(owner.authId),
      ],
    });

    const stored = await storedConnectAccountId(owner.authId);
    const created = await Promise.all(
      mocks.accountsCreate.mock.results.map(
        (result) => result.value as Promise<{ id: string }>,
      ),
    );
    const createdIds = created.map(({ id }) => id);
    const loser = createdIds.find((id) => id !== stored);

    expect(mocks.accountsCreate).toHaveBeenCalledTimes(2);
    expect(stored).not.toBeNull();
    expect(createdIds).toContain(stored);
    expect(loser).toBeDefined();
    expect(results).toEqual([
      {
        status: "fulfilled",
        value: `https://connect.example.test/login/${stored}`,
      },
      {
        status: "fulfilled",
        value: `https://connect.example.test/login/${stored}`,
      },
    ]);
    expect(mocks.loginLink.mock.calls).toEqual([[stored], [stored]]);
    expect(mocks.accountsRetrieve).toHaveBeenCalledWith(stored, {
      include: ["requirements"],
    });

    const orphaned = warn.mock.calls.filter(
      ([entry]) => entry.eventName === "connect.account.orphaned",
    );
    expect(orphaned).toHaveLength(1);
    expect(orphaned[0]![0].attributes).toEqual({
      "owner.type": "freelancer",
      "owner.id": owner.accountId,
      "stripe.connect_account_id": loser,
      "stripe.stored_connect_account_id": stored,
    });
    expect(JSON.stringify(orphaned[0]![0])).not.toContain("@example.test");
    expect(JSON.stringify(orphaned[0]![0])).not.toContain(owner.authId);
  });

  it("logs nothing when the racing request received the same account from Stripe", async () => {
    const warn = vi.spyOn(logger, "warn");
    const owner = await insertFreelancer();
    const sharedId = `acct_${randomUUID()}`;
    mocks.accountsCreate.mockResolvedValue({
      id: sharedId,
      requirements: { entries: [] },
    });

    const results = await raceBlocked<string>({
      hold: holdRowLock("accounts", owner.accountId),
      queryPattern: STORE_CONNECT_ACCOUNT,
      starts: [
        () => getFreelancerPayoutManagementUrl(owner.authId),
        () => getFreelancerPayoutManagementUrl(owner.authId),
      ],
    });

    expect(await storedConnectAccountId(owner.authId)).toBe(sharedId);
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    expect(mocks.loginLink.mock.calls).toEqual([[sharedId], [sharedId]]);
    expect(mocks.accountsRetrieve).not.toHaveBeenCalled();
    expect(
      warn.mock.calls.filter(
        ([entry]) => entry.eventName === "connect.account.orphaned",
      ),
    ).toEqual([]);
  });

  it("sends the same key for the same owner in one window and another key per owner", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2_000_000 * WINDOW_MS + 1234);
    try {
      const first = await insertFreelancer();
      const second = await insertFreelancer();

      await getFreelancerPayoutManagementUrl(first.authId);
      await db
        .update(accounts)
        .set({ stripe_connect_account_id: null })
        .where(eq(accounts.auth_id, first.authId));
      await getFreelancerPayoutManagementUrl(first.authId);
      await getFreelancerPayoutManagementUrl(second.authId);

      const [params] = mocks.accountsCreate.mock.calls[0]!;
      const keys = createKeys();
      expect(keys[0]).toBe(
        connectAccountIdempotencyKey(
          ["freelancer", first.accountId],
          stripeIdempotencyWindow(),
          params,
        ),
      );
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
      expect(keys[2]).toContain(second.accountId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never creates an account when one is already stored", async () => {
    const existing = `acct_${randomUUID()}`;
    const owner = await insertFreelancer(existing);

    const url = await getFreelancerPayoutManagementUrl(owner.authId);

    expect(url).toBe(`https://connect.example.test/login/${existing}`);
    expect(mocks.accountsCreate).not.toHaveBeenCalled();
    expect(await storedConnectAccountId(owner.authId)).toBe(existing);
  });
});
