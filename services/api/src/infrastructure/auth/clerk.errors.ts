import {
  CLERK_UNAVAILABLE_NETWORK_CODES,
  CLERK_UNAVAILABLE_REASONS,
} from "@/infrastructure/constants/index.js";
import {
  ExternalCallError,
  networkCodeOf,
} from "@/infrastructure/utils/external-call.utils.js";

const MAX_CAUSE_DEPTH = 4;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const hasUnavailableCode = (error: unknown): boolean => {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && isRecord(current);
    depth += 1
  ) {
    const { code } = current;
    if (typeof code === "string" && CLERK_UNAVAILABLE_NETWORK_CODES.has(code)) {
      return true;
    }
    current = current.cause;
  }
  return false;
};

const isNetworkFailure = (error: unknown): boolean =>
  networkCodeOf(error) !== undefined || hasUnavailableCode(error);

const isUnparsableJwksResponse = (error: unknown): boolean =>
  error instanceof SyntaxError && !("reason" in error);

export const isClerkOutage = (error: unknown): boolean => {
  if (isNetworkFailure(error) || isUnparsableJwksResponse(error)) return true;
  if (!isRecord(error)) return false;
  const { reason } = error;
  return typeof reason === "string" && CLERK_UNAVAILABLE_REASONS.has(reason);
};

export const isClerkUnavailable = (error: unknown): boolean =>
  error instanceof ExternalCallError || isClerkOutage(error);

export const clerkFailureKind = (error: unknown): string => {
  if (error instanceof ExternalCallError) return error.kind;
  if (isNetworkFailure(error)) return "network";
  return "jwks_unavailable";
};
