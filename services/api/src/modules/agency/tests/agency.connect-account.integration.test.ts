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
      agencyDashboard: "http://localhost:3003",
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
import { accounts, agency_metadata } from "@/test/support/tables.js";
import { assertTestDatabase } from "@/test/setup/assert-test-database.js";
import { holdRowLock, raceBlocked } from "@/test/support/lock-holder.js";
import {
  connectAccountIdempotencyKey,
  stripeIdempotencyWindow,
} from "@/infrastructure/payments/stripe.idempotency.js";
import { getAgencyPayoutManagementUrl } from "@/modules/agency/services/agency.earnings.service.js";

const PREFIX = "agency-connect-it-";
const WINDOW_MS = 10 * 60_000;
const STORE_CONNECT_ACCOUNT =
  'update "agency_metadata" set "stripe_connect_account_id"%';

const insertAgency = async (stripeConnectAccountId: string | null = null) => {
  const ownerId = `${PREFIX}${randomUUID()}`;
  await db.insert(accounts).values({
    auth_id: ownerId,
    email: `${ownerId}@example.test`,
    role: "FREELANCER",
  });
  const [row] = await db
    .insert(agency_metadata)
    .values({
      owner_id: ownerId,
      name: "Connect race agency",
      size: "2-10",
      specialty: "Engineering",
      overview: "Agency used by the Connect account race test.",
      stripe_connect_account_id: stripeConnectAccountId,
    })
    .returning({ id: agency_metadata.id });
  return { ownerId, agencyId: row!.id };
};

const storedConnectAccountId = async (agencyId: string) => {
  const [row] = await db
    .select({ id: agency_metadata.stripe_connect_account_id })
    .from(agency_metadata)
    .where(eq(agency_metadata.id, agencyId));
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
  mocks.accountLinksCreate.mockImplementation(
    async ({ account }: { account: string }) => ({
      url: `https://connect.example.test/onboarding/${account}`,
    }),
  );
});

describe("agency Connect account creation", () => {
  it("stores exactly one account when two requests race and both answer with its link", async () => {
    const warn = vi.spyOn(logger, "warn");
    const agency = await insertAgency();

    const results = await raceBlocked<string>({
      hold: holdRowLock("agency_metadata", agency.agencyId),
      queryPattern: STORE_CONNECT_ACCOUNT,
      starts: [
        () => getAgencyPayoutManagementUrl(agency.agencyId),
        () => getAgencyPayoutManagementUrl(agency.agencyId),
      ],
    });

    const stored = await storedConnectAccountId(agency.agencyId);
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

    const orphaned = warn.mock.calls.filter(
      ([entry]) => entry.eventName === "connect.account.orphaned",
    );
    expect(orphaned).toHaveLength(1);
    expect(orphaned[0]![0].attributes).toEqual({
      "owner.type": "agency",
      "owner.id": agency.agencyId,
      "stripe.connect_account_id": loser,
      "stripe.stored_connect_account_id": stored,
    });
    expect(JSON.stringify(orphaned[0]![0])).not.toContain("@example.test");
    expect(JSON.stringify(orphaned[0]![0])).not.toContain(agency.ownerId);
  });

  it("sends the losing request to onboarding for the stored account when it still has requirements", async () => {
    const agency = await insertAgency();
    mocks.accountsCreate.mockImplementation(async () => ({
      id: `acct_${randomUUID()}`,
      requirements: {
        entries: [
          {
            awaiting_action_from: "user",
            minimum_deadline: { status: "currently_due" },
          },
        ],
      },
    }));
    mocks.accountsRetrieve.mockResolvedValue({
      requirements: {
        entries: [
          {
            awaiting_action_from: "user",
            minimum_deadline: { status: "currently_due" },
          },
        ],
      },
    });

    const results = await raceBlocked<string>({
      hold: holdRowLock("agency_metadata", agency.agencyId),
      queryPattern: STORE_CONNECT_ACCOUNT,
      starts: [
        () => getAgencyPayoutManagementUrl(agency.agencyId),
        () => getAgencyPayoutManagementUrl(agency.agencyId),
      ],
    });

    const stored = await storedConnectAccountId(agency.agencyId);
    expect(results).toEqual([
      {
        status: "fulfilled",
        value: `https://connect.example.test/onboarding/${stored}`,
      },
      {
        status: "fulfilled",
        value: `https://connect.example.test/onboarding/${stored}`,
      },
    ]);
    expect(
      mocks.accountLinksCreate.mock.calls.map(([params]) => params.account),
    ).toEqual([stored, stored]);
  });

  it("sends the same key for the same agency in one window and another key per agency", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2_000_000 * WINDOW_MS + 1234);
    try {
      const first = await insertAgency();
      const second = await insertAgency();

      await getAgencyPayoutManagementUrl(first.agencyId);
      await db
        .update(agency_metadata)
        .set({ stripe_connect_account_id: null })
        .where(eq(agency_metadata.id, first.agencyId));
      await getAgencyPayoutManagementUrl(first.agencyId);
      await getAgencyPayoutManagementUrl(second.agencyId);

      const [params] = mocks.accountsCreate.mock.calls[0]!;
      const keys = createKeys();
      expect(keys[0]).toBe(
        connectAccountIdempotencyKey(
          ["agency", first.agencyId],
          stripeIdempotencyWindow(),
          params,
        ),
      );
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
      expect(keys[2]).toContain(second.agencyId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never creates an account when one is already stored", async () => {
    const existing = `acct_${randomUUID()}`;
    const agency = await insertAgency(existing);

    const url = await getAgencyPayoutManagementUrl(agency.agencyId);

    expect(url).toBe(`https://connect.example.test/login/${existing}`);
    expect(mocks.accountsCreate).not.toHaveBeenCalled();
    expect(await storedConnectAccountId(agency.agencyId)).toBe(existing);
  });
});
