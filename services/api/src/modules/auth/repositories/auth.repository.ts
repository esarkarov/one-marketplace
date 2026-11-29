import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbExecutor } from "@/database/database.types.js";
import { accounts } from "@/modules/auth/models/auth.model.js";

export const setStripeCustomerId = async (
  executor: DbExecutor,
  accountId: string,
  customerId: string,
) => {
  await executor
    .update(accounts)
    .set({ stripe_customer_id: customerId, updated_at: new Date() })
    .where(eq(accounts.auth_id, accountId));
};

export const markClientOnboardingComplete = async (
  executor: DbExecutor,
  userId: string,
  now: Date,
) => {
  const [account] = await executor
    .update(accounts)
    .set({
      isOnboardingComplete: true,
      updated_at: now,
    })
    .where(and(eq(accounts.auth_id, userId), eq(accounts.role, "CLIENT")))
    .returning({
      id: accounts.id,
      identityVerified: accounts.identityVerified,
      paymentMethodVerified: accounts.paymentMethodVerified,
    });
  return account;
};

export const markFreelancerOnboardingComplete = async (
  executor: DbExecutor,
  userId: string,
) => {
  const [account] = await executor
    .update(accounts)
    .set({ isOnboardingComplete: true })
    .where(and(eq(accounts.auth_id, userId), eq(accounts.role, "FREELANCER")))
    .returning();
  return account;
};

export const markPaymentMethodVerified = async (
  executor: DbExecutor,
  accountId: string,
) => {
  await executor
    .update(accounts)
    .set({ paymentMethodVerified: true, updated_at: new Date() })
    .where(eq(accounts.auth_id, accountId));
};

export const markIdentityVerified = async (
  executor: DbExecutor,
  accountId: string,
  role: "CLIENT" | "FREELANCER",
) => {
  const [account] = await executor
    .update(accounts)
    .set({ identityVerified: true, updated_at: new Date() })
    .where(and(eq(accounts.auth_id, accountId), eq(accounts.role, role)))
    .returning({ id: accounts.id });
  return account !== undefined;
};

export const setStripeConnectAccountIdIfUnset = async (
  executor: DbExecutor,
  authId: string,
  connectAccountId: string,
) => {
  const [account] = await executor
    .update(accounts)
    .set({
      stripe_connect_account_id: connectAccountId,
      updated_at: new Date(),
    })
    .where(
      and(
        eq(accounts.auth_id, authId),
        isNull(accounts.stripe_connect_account_id),
      ),
    )
    .returning({ id: accounts.id });
  return account !== undefined;
};

export const insertAccountIfAbsent = async (
  executor: DbExecutor,
  input: {
    userId: string;
    email: string;
    role: "CLIENT" | "FREELANCER";
    displayName: string | null;
    avatarUrl: string | null;
    now: Date;
  },
) => {
  await executor
    .insert(accounts)
    .values({
      auth_id: input.userId,
      email: input.email,
      display_name: input.displayName,
      avatar_url: input.avatarUrl,
      role: input.role,
      identityVerified: false,
      isOnboardingComplete: false,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflictDoNothing({
      target: accounts.auth_id,
    });
};

export const findAccountDisplay = async (
  executor: DbExecutor,
  authId: string,
) => {
  const [row] = await executor
    .select({
      displayName: accounts.display_name,
      avatarUrl: accounts.avatar_url,
    })
    .from(accounts)
    .where(eq(accounts.auth_id, authId))
    .limit(1);
  return row;
};

export const findAccountPublicIds = async (
  executor: DbExecutor,
  authIds: string[],
): Promise<Map<string, string>> => {
  const unique = [...new Set(authIds)];
  if (unique.length === 0) return new Map();

  const rows = await executor
    .select({ authId: accounts.auth_id, id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.auth_id, unique));
  return new Map(rows.map(({ authId, id }) => [authId, id]));
};

export const listAccountDisplays = (executor: DbExecutor, authIds: string[]) =>
  executor
    .select({
      authId: accounts.auth_id,
      displayName: accounts.display_name,
      avatarUrl: accounts.avatar_url,
    })
    .from(accounts)
    .where(inArray(accounts.auth_id, authIds));

export const listAccountEmails = (executor: DbExecutor, authIds: string[]) =>
  executor
    .select({ authId: accounts.auth_id, email: accounts.email })
    .from(accounts)
    .where(inArray(accounts.auth_id, authIds));

export const updateAccountDisplay = async (
  executor: DbExecutor,
  authId: string,
  display: { displayName: string | null; avatarUrl: string | null },
) => {
  await executor
    .update(accounts)
    .set({
      display_name: display.displayName,
      avatar_url: display.avatarUrl,
    })
    .where(eq(accounts.auth_id, authId));
};

export const findAccountOnboardingState = async (
  executor: DbExecutor,
  userId: string,
  role: "CLIENT" | "FREELANCER",
) => {
  const [account] = await executor
    .select({
      id: accounts.id,
      isOnboardingComplete: accounts.isOnboardingComplete,
    })
    .from(accounts)
    .where(and(eq(accounts.auth_id, userId), eq(accounts.role, role)))
    .limit(1);
  return account;
};

export const findAccountIdByAuthId = async (
  executor: DbExecutor,
  authId: string,
) => {
  const [account] = await executor
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.auth_id, authId))
    .limit(1);
  return account?.id ?? null;
};
