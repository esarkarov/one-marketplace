import { ApiError } from "@onemarketplace/api-client";
import { describe, expect, it } from "vitest";
import { apiErrorView, classifyApiError, describeApiError } from "./api-errors";

const apiError = (status: number, code: string, message = "raw detail") =>
  new ApiError({ status, code, message, requestId: "req-1" });

describe("classifyApiError", () => {
  it("treats 401 as signed out", () => {
    expect(classifyApiError(apiError(401, "UNAUTHORIZED"))).toEqual({
      kind: "signed-out",
    });
  });

  it("treats 503 as a retryable unavailable state, not a sign-out", () => {
    const outcome = classifyApiError(
      apiError(503, "SERVICE_UNAVAILABLE", "Internal server error."),
    );
    expect(outcome).toEqual({ kind: "unavailable", requestId: "req-1" });
    const view = apiErrorView(outcome);
    expect(view.retryable).toBe(true);
    expect(view.title).toBe("Service unavailable");
    expect(view.message).toContain("still signed in");
    expect(view.message).not.toContain("Internal server error.");
  });

  it("surfaces the API code for 4xx domain errors without the raw message", () => {
    const outcome = classifyApiError(
      apiError(409, "PROPOSAL_ALREADY_SUBMITTED", "secret server text"),
    );
    expect(outcome).toEqual({
      kind: "domain",
      status: 409,
      code: "PROPOSAL_ALREADY_SUBMITTED",
      requestId: "req-1",
    });
    const view = apiErrorView(outcome);
    expect(view.code).toBe("PROPOSAL_ALREADY_SUBMITTED");
    expect(view.message).toContain("PROPOSAL_ALREADY_SUBMITTED");
    expect(view.message).not.toContain("secret server text");
    expect(view.reference).toBe("req-1");
    expect(view.retryable).toBe(false);
  });

  it("shows the generic error state for other 5xx", () => {
    for (const status of [500, 502, 504]) {
      const view = describeApiError(
        apiError(status, "INTERNAL_ERROR", "stack"),
      );
      expect(view.title).toBe("Something went wrong");
      expect(view.message).not.toContain("stack");
      expect(view.code).toBeNull();
      expect(view.reference).toBe("req-1");
      expect(view.retryable).toBe(true);
    }
  });

  it("treats a network failure as retryable", () => {
    expect(classifyApiError(apiError(0, "NETWORK_ERROR"))).toEqual({
      kind: "network",
    });
    expect(describeApiError(apiError(0, "NETWORK_ERROR")).retryable).toBe(true);
  });

  it("treats a non-API error as a server error with a generic message", () => {
    const view = describeApiError(new Error("TypeError: x is undefined"));
    expect(view.title).toBe("Something went wrong");
    expect(view.message).not.toContain("TypeError");
    expect(view.reference).toBeNull();
  });
});
