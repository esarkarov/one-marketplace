import { isApiError } from "@onemarketplace/api-client";

export type ApiErrorOutcome =
  | { kind: "signed-out" }
  | { kind: "unavailable"; requestId: string | null }
  | { kind: "network" }
  | { kind: "domain"; status: number; code: string; requestId: string | null }
  | { kind: "server"; requestId: string | null };

export interface ApiErrorView {
  title: string;
  message: string;
  code: string | null;
  reference: string | null;
  retryable: boolean;
}

export const classifyApiError = (error: unknown): ApiErrorOutcome => {
  if (!isApiError(error)) return { kind: "server", requestId: null };
  const requestId = error.requestId ?? null;
  if (error.status === 0) return { kind: "network" };
  if (error.status === 401) return { kind: "signed-out" };
  if (error.status === 503) return { kind: "unavailable", requestId };
  if (error.status >= 400 && error.status < 500) {
    return {
      kind: "domain",
      status: error.status,
      code: error.code,
      requestId,
    };
  }
  return { kind: "server", requestId };
};

export const apiErrorView = (outcome: ApiErrorOutcome): ApiErrorView => {
  switch (outcome.kind) {
    case "signed-out":
      return {
        title: "You are signed out",
        message: "Your session has ended. Sign in again to continue.",
        code: null,
        reference: null,
        retryable: false,
      };
    case "unavailable":
      return {
        title: "Service unavailable",
        message:
          "OneMarketplace is temporarily unavailable. You are still signed in; try again in a moment.",
        code: null,
        reference: outcome.requestId,
        retryable: true,
      };
    case "network":
      return {
        title: "Could not reach the server",
        message: "Check your connection and try again.",
        code: null,
        reference: null,
        retryable: true,
      };
    case "domain":
      return {
        title: "Request not completed",
        message: `The request could not be completed (${outcome.code}).`,
        code: outcome.code,
        reference: outcome.requestId,
        retryable: false,
      };
    case "server":
      return {
        title: "Something went wrong",
        message: "Something went wrong. Please try again.",
        code: null,
        reference: outcome.requestId,
        retryable: true,
      };
  }
};

export const describeApiError = (error: unknown): ApiErrorView =>
  apiErrorView(classifyApiError(error));

export const sessionExpiredView = (requestId: string | null): ApiErrorView => ({
  title: "Session expired",
  message: "We could not confirm your session. Try again or sign out.",
  code: null,
  reference: requestId,
  retryable: true,
});
