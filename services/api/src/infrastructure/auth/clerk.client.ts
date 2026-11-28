import {
  createClerkClient,
  verifyToken as clerkVerifyToken,
} from "@clerk/backend";
import { env } from "@/config/env.js";
import { isClerkOutage } from "@/infrastructure/auth/clerk.errors.js";
import { callExternal } from "@/infrastructure/utils/external-call.utils.js";
import { createLazyClient } from "@/infrastructure/utils/lazy-client.utils.js";

export const clerk = createLazyClient(() =>
  createClerkClient({ secretKey: env.clerkSecretKey }),
);

type VerifiedClaims = Awaited<ReturnType<typeof clerkVerifyToken>>;

type VerifyOutcome =
  { ok: true; claims: VerifiedClaims } | { ok: false; error: unknown };

export const verifyToken = async (
  ...args: Parameters<typeof clerkVerifyToken>
): Promise<VerifiedClaims> => {
  const outcome = await callExternal(
    "clerk.verifyToken",
    async (): Promise<VerifyOutcome> => {
      try {
        return { ok: true, claims: await clerkVerifyToken(...args) };
      } catch (error) {
        if (isClerkOutage(error)) throw error;
        return { ok: false, error };
      }
    },
  );
  if (!outcome.ok) throw outcome.error;
  return outcome.claims;
};
