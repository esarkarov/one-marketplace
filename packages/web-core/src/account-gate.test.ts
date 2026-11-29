import { ApiError } from "@onemarketplace/api-client";
import { describe, expect, it } from "vitest";
import { decideAccountGate, decideAccountGateWithErrors } from "./account-gate";

const ONBOARDING_PATH = "/profile/edit";
const gate = {
  expectedRole: "client" as const,
  onboardingPath: ONBOARDING_PATH,
};

const ready = {
  role: "client" as const,
  accountExists: true,
  isOnboarded: true,
};

describe("decideAccountGate", () => {
  it("waits while the account status loads", () => {
    expect(
      decideAccountGate({
        status: "pending",
        auth: undefined,
        pathname: "/",
        ...gate,
      }),
    ).toEqual({ action: "wait" });
    expect(
      decideAccountGate({
        status: "success",
        auth: null,
        pathname: "/",
        ...gate,
      }),
    ).toEqual({ action: "wait" });
  });

  it("sends a failed status check to the landing page", () => {
    expect(
      decideAccountGate({
        status: "error",
        auth: undefined,
        pathname: "/",
        ...gate,
      }),
    ).toEqual({ action: "redirect-landing" });
  });

  it("sends a missing account or another role to the landing page", () => {
    expect(
      decideAccountGate({
        status: "success",
        auth: { ...ready, accountExists: false },
        pathname: "/jobs",
        ...gate,
      }),
    ).toEqual({ action: "redirect-landing" });
    expect(
      decideAccountGate({
        status: "success",
        auth: { ...ready, role: "freelancer" },
        pathname: "/jobs",
        ...gate,
      }),
    ).toEqual({ action: "redirect-landing" });
  });

  it("sends a client that is not onboarded to the profile editor", () => {
    expect(
      decideAccountGate({
        status: "success",
        auth: { ...ready, isOnboarded: false },
        pathname: "/jobs",
        ...gate,
      }),
    ).toEqual({ action: "redirect", to: ONBOARDING_PATH });
  });

  it("lets a client that is not onboarded edit the profile", () => {
    expect(
      decideAccountGate({
        status: "success",
        auth: { ...ready, isOnboarded: false },
        pathname: "/profile/edit",
        ...gate,
      }),
    ).toEqual({ action: "allow" });
  });

  it("allows an onboarded client everywhere", () => {
    expect(
      decideAccountGate({
        status: "success",
        auth: ready,
        pathname: "/jobs",
        ...gate,
      }),
    ).toEqual({ action: "allow" });
    expect(
      decideAccountGate({
        status: "success",
        auth: ready,
        pathname: "/profile/edit",
        ...gate,
      }),
    ).toEqual({ action: "allow" });
  });

  it("takes the expected role and onboarding path as parameters", () => {
    const freelancer = { ...ready, role: "freelancer" as const };
    const params = {
      status: "success" as const,
      expectedRole: "freelancer" as const,
      onboardingPath: "/my-profile",
    };
    expect(
      decideAccountGate({ ...params, auth: freelancer, pathname: "/jobs" }),
    ).toEqual({ action: "allow" });
    expect(
      decideAccountGate({ ...params, auth: ready, pathname: "/jobs" }),
    ).toEqual({ action: "redirect-landing" });
    expect(
      decideAccountGate({
        ...params,
        auth: { ...freelancer, isOnboarded: false },
        pathname: "/jobs",
      }),
    ).toEqual({ action: "redirect", to: "/my-profile" });
  });
});

describe("decideAccountGateWithErrors", () => {
  const freelancerGate = {
    expectedRole: "freelancer" as const,
    onboardingPath: ONBOARDING_PATH,
  };
  const failed = (status: number, code: string) => ({
    status: "error" as const,
    auth: undefined,
    error: new ApiError({ status, code, message: "x", requestId: "req-9" }),
    pathname: "/jobs",
    ...freelancerGate,
  });

  it("sends a 401 through the signed-out flow to the landing page", () => {
    expect(decideAccountGateWithErrors(failed(401, "UNAUTHORIZED"))).toEqual({
      action: "redirect-landing",
    });
  });

  it("keeps the session on a 503 and shows the unavailable state", () => {
    const decision = decideAccountGateWithErrors(
      failed(503, "SERVICE_UNAVAILABLE"),
    );
    expect(decision).toEqual({
      action: "error",
      outcome: { kind: "unavailable", requestId: "req-9" },
    });
    expect(decision.action).not.toBe("redirect-landing");
    expect(decision.action).not.toBe("redirect");
  });

  it("shows the domain code for a 4xx", () => {
    expect(decideAccountGateWithErrors(failed(403, "FORBIDDEN"))).toEqual({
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
    expect(decideAccountGateWithErrors(failed(500, "INTERNAL_ERROR"))).toEqual({
      action: "error",
      outcome: { kind: "server", requestId: "req-9" },
    });
  });

  it("shows the generic error state for a non-API error", () => {
    expect(
      decideAccountGateWithErrors({
        ...failed(500, "INTERNAL_ERROR"),
        error: new Error("boom"),
      }),
    ).toEqual({
      action: "error",
      outcome: { kind: "server", requestId: null },
    });
  });

  it("waits while pending", () => {
    expect(
      decideAccountGateWithErrors({
        status: "pending",
        auth: undefined,
        error: null,
        pathname: "/",
        ...freelancerGate,
      }),
    ).toEqual({ action: "wait" });
  });

  it("allows an onboarded freelancer", () => {
    expect(
      decideAccountGateWithErrors({
        status: "success",
        auth: { role: "freelancer", accountExists: true, isOnboarded: true },
        error: null,
        pathname: "/jobs",
        ...freelancerGate,
      }),
    ).toEqual({ action: "allow" });
  });

  it("sends a freelancer who is not onboarded to the profile editor", () => {
    expect(
      decideAccountGateWithErrors({
        status: "success",
        auth: { role: "freelancer", accountExists: true, isOnboarded: false },
        error: null,
        pathname: "/jobs",
        ...freelancerGate,
      }),
    ).toEqual({ action: "redirect", to: ONBOARDING_PATH });
  });

  it("sends a client account or a missing account to the landing page", () => {
    for (const auth of [
      { role: "client" as const, accountExists: true, isOnboarded: true },
      { role: "freelancer" as const, accountExists: false, isOnboarded: false },
    ]) {
      expect(
        decideAccountGateWithErrors({
          status: "success",
          auth,
          error: null,
          pathname: "/",
          ...freelancerGate,
        }),
      ).toEqual({ action: "redirect-landing" });
    }
  });
});
