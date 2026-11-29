import { ApiError } from "@onemarketplace/api-client";
import { decideSessionAccountGate } from "@onemarketplace/web-core";
import { describe, expect, it } from "vitest";
import { gateScreen } from "./gate-screen";

const GATE = {
  expectedRole: "freelancer" as const,
  onboardingPath: "/profile/edit",
};

const failed = (status: number, code: string, requestId?: string) => ({
  status: "error" as const,
  auth: undefined,
  error: new ApiError({
    status,
    code,
    message: "Authentication token is invalid or expired.",
    ...(requestId ? { requestId } : {}),
  }),
  pathname: "/jobs",
  ...GATE,
});

describe("freelancer session gate screen", () => {
  it("shows the expired state after the 401 retry and never the landing redirect", () => {
    const decision = decideSessionAccountGate(
      failed(401, "UNAUTHORIZED", "req-9"),
    );
    expect(decision).toEqual({ action: "signed-out", requestId: "req-9" });

    const screen = gateScreen(decision);
    expect(screen.kind).toBe("expired");
    expect(screen.kind).not.toBe("landing");
    if (screen.kind !== "expired") throw new Error("expected expired");
    expect(screen.view.title).toBe("Session expired");
    expect(screen.view.reference).toBe("req-9");
    expect(screen.view.message).not.toContain("invalid or expired");
  });

  it("shows no reference when the 401 has no request id", () => {
    const screen = gateScreen(
      decideSessionAccountGate(failed(401, "UNAUTHORIZED")),
    );
    if (screen.kind !== "expired") throw new Error("expected expired");
    expect(screen.view.reference).toBeNull();
  });

  it("keeps the retryable error screen for a 503 and a 500", () => {
    expect(
      gateScreen(
        decideSessionAccountGate(failed(503, "SERVICE_UNAVAILABLE", "r")),
      ),
    ).toMatchObject({ kind: "error", view: { title: "Service unavailable" } });
    expect(
      gateScreen(decideSessionAccountGate(failed(500, "INTERNAL_ERROR", "r"))),
    ).toMatchObject({ kind: "error", view: { title: "Something went wrong" } });
  });

  it("still sends a missing account to the landing page", () => {
    const decision = decideSessionAccountGate({
      status: "success",
      auth: { role: "freelancer", accountExists: false, isOnboarded: false },
      error: null,
      pathname: "/jobs",
      ...GATE,
    });
    expect(gateScreen(decision)).toEqual({ kind: "landing" });
  });
});
