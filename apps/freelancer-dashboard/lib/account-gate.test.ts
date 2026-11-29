import { ApiError } from "@onemarketplace/api-client";
import { describe, expect, it } from "vitest";
import { decideFreelancerGate, ONBOARDING_PATH } from "./account-gate";

const failed = (status: number, code: string) => ({
  status: "error" as const,
  auth: undefined,
  error: new ApiError({ status, code, message: "x", requestId: "req-9" }),
  pathname: "/jobs",
});

describe("decideFreelancerGate", () => {
  it("sends a 401 through the signed-out flow to the landing page", () => {
    expect(decideFreelancerGate(failed(401, "UNAUTHORIZED"))).toEqual({
      action: "redirect-landing",
    });
  });

  it("keeps the session on a 503 and shows the unavailable state", () => {
    const decision = decideFreelancerGate(failed(503, "SERVICE_UNAVAILABLE"));
    expect(decision).toEqual({
      action: "error",
      outcome: { kind: "unavailable", requestId: "req-9" },
    });
    expect(decision.action).not.toBe("redirect-landing");
    expect(decision.action).not.toBe("redirect");
  });

  it("shows the domain code for a 4xx", () => {
    expect(decideFreelancerGate(failed(403, "FORBIDDEN"))).toEqual({
      action: "error",
      outcome: {
        kind: "domain",
        status: 403,
        code: "FORBIDDEN",
        requestId: "req-9",
      },
    });
  });

  it("shows the generic error state for a 500", () => {
    expect(decideFreelancerGate(failed(500, "INTERNAL_ERROR"))).toEqual({
      action: "error",
      outcome: { kind: "server", requestId: "req-9" },
    });
  });

  it("waits while pending", () => {
    expect(
      decideFreelancerGate({
        status: "pending",
        auth: undefined,
        error: null,
        pathname: "/",
      }),
    ).toEqual({ action: "wait" });
  });

  it("allows an onboarded freelancer", () => {
    expect(
      decideFreelancerGate({
        status: "success",
        auth: { role: "freelancer", accountExists: true, isOnboarded: true },
        error: null,
        pathname: "/jobs",
      }),
    ).toEqual({ action: "allow" });
  });

  it("sends a freelancer who is not onboarded to the profile editor", () => {
    expect(
      decideFreelancerGate({
        status: "success",
        auth: { role: "freelancer", accountExists: true, isOnboarded: false },
        error: null,
        pathname: "/jobs",
      }),
    ).toEqual({ action: "redirect", to: ONBOARDING_PATH });
  });

  it("sends a client account or a missing account to the landing page", () => {
    for (const auth of [
      { role: "client" as const, accountExists: true, isOnboarded: true },
      { role: "freelancer" as const, accountExists: false, isOnboarded: false },
    ]) {
      expect(
        decideFreelancerGate({
          status: "success",
          auth,
          error: null,
          pathname: "/",
        }),
      ).toEqual({ action: "redirect-landing" });
    }
  });
});
