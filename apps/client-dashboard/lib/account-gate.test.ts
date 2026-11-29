import { ApiError } from "@onemarketplace/api-client";
import {
  apiErrorView,
  decideAccountGateWithErrors,
} from "@onemarketplace/web-core";
import { describe, expect, it } from "vitest";
import { CLIENT_GATE } from "./account-gate";

const failed = (status: number, code: string) => ({
  status: "error" as const,
  auth: undefined,
  error: new ApiError({
    status,
    code,
    message: "Internal server error.",
    requestId: "req-3",
  }),
  pathname: "/jobs",
  ...CLIENT_GATE,
});

describe("client account gate", () => {
  it("keeps the session on a 503 from /auth/status and shows the retryable state", () => {
    const decision = decideAccountGateWithErrors(
      failed(503, "SERVICE_UNAVAILABLE"),
    );
    expect(decision).toEqual({
      action: "error",
      outcome: { kind: "unavailable", requestId: "req-3" },
    });
    if (decision.action !== "error") throw new Error("expected error");
    const view = apiErrorView(decision.outcome);
    expect(view.retryable).toBe(true);
    expect(view.title).toBe("Service unavailable");
    expect(view.message).toContain("still signed in");
    expect(view.message).not.toContain("Internal server error.");
  });

  it("keeps the session on a 500 from /auth/status and shows the retryable state", () => {
    const decision = decideAccountGateWithErrors(failed(500, "INTERNAL_ERROR"));
    expect(decision).toEqual({
      action: "error",
      outcome: { kind: "server", requestId: "req-3" },
    });
    if (decision.action !== "error") throw new Error("expected error");
    const view = apiErrorView(decision.outcome);
    expect(view.retryable).toBe(true);
    expect(view.title).toBe("Something went wrong");
    expect(view.reference).toBe("req-3");
    expect(view.message).not.toContain("Internal server error.");
  });

  it("still sends a 401 to the landing page", () => {
    expect(decideAccountGateWithErrors(failed(401, "UNAUTHORIZED"))).toEqual({
      action: "redirect-landing",
    });
  });

  it("gates on the client role and the client onboarding path", () => {
    const auth = { role: "client" as const, accountExists: true };
    expect(
      decideAccountGateWithErrors({
        status: "success",
        auth: { ...auth, isOnboarded: false },
        error: null,
        pathname: "/jobs",
        ...CLIENT_GATE,
      }),
    ).toEqual({ action: "redirect", to: "/profile/edit" });
    expect(
      decideAccountGateWithErrors({
        status: "success",
        auth: { ...auth, role: "freelancer", isOnboarded: true },
        error: null,
        pathname: "/jobs",
        ...CLIENT_GATE,
      }),
    ).toEqual({ action: "redirect-landing" });
  });
});
