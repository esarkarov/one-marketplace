import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(),
  verifyToken: hoisted.verifyToken,
}));
vi.mock("@/config/logger.js", () => ({
  logger: {
    debug: vi.fn().mockResolvedValue(undefined),
    info: vi.fn().mockResolvedValue(undefined),
    warn: hoisted.warn,
    error: vi.fn().mockResolvedValue(undefined),
  },
}));

const { verifyToken } = await import("@/infrastructure/auth/clerk.client.js");
const { isClerkUnavailable, clerkFailureKind } =
  await import("@/infrastructure/auth/clerk.errors.js");
const { ExternalCallError } =
  await import("@/infrastructure/utils/external-call.utils.js");
const { EXTERNAL_POLICIES } =
  await import("@/infrastructure/constants/index.js");

const options = { secretKey: "sk_test" };

const failedCallLogs = () =>
  hoisted.warn.mock.calls.filter(
    ([entry]) =>
      (entry as { eventName?: string }).eventName === "external.call.failed",
  );

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.warn.mockResolvedValue(undefined);
});

describe("clerk.verifyToken policy", () => {
  it("has a 5 s timeout and no retry", () => {
    const policy = EXTERNAL_POLICIES["clerk.verifyToken"];
    expect(policy.timeoutMs).toBe(5_000);
    expect(policy.idempotent).toBe(true);
    expect("retry" in policy).toBe(false);
  });
});

describe("verifyToken", () => {
  it("returns the claims of a valid token", async () => {
    hoisted.verifyToken.mockResolvedValue({ sub: "user_1", sid: "sess_1" });

    await expect(verifyToken("token", options)).resolves.toEqual({
      sub: "user_1",
      sid: "sess_1",
    });
    expect(hoisted.verifyToken).toHaveBeenCalledWith("token", options);
  });

  it.each([
    ["an expired token", "token-expired"],
    ["an invalid token", "token-invalid"],
    ["a bad signature", "token-invalid-signature"],
    ["a wrong authorized party", "token-invalid-authorized-parties"],
  ])(
    "rethrows the Clerk error for %s, once, without an external failure log",
    async (_name, reason) => {
      const failure = Object.assign(new Error(reason), { reason });
      hoisted.verifyToken.mockRejectedValue(failure);

      const error = await verifyToken("token", options).catch((e) => e);

      expect(error).toBe(failure);
      expect(isClerkUnavailable(error)).toBe(false);
      expect(hoisted.verifyToken).toHaveBeenCalledTimes(1);
      expect(failedCallLogs()).toHaveLength(0);
    },
  );

  it("fails with a timeout ExternalCallError at the 5 s timeout and tries once", async () => {
    const controller = new AbortController();
    const spy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => controller.signal);
    hoisted.verifyToken.mockReturnValue(new Promise(() => undefined));

    try {
      const pending = verifyToken("token", options).catch((e) => e);
      controller.abort(new DOMException("timed out", "TimeoutError"));
      const error = await pending;

      expect(spy).toHaveBeenCalledWith(5_000);
      expect(error).toBeInstanceOf(ExternalCallError);
      expect(error).toMatchObject({ kind: "timeout", attempts: 1 });
      expect(isClerkUnavailable(error)).toBe(true);
      expect(clerkFailureKind(error)).toBe("timeout");
      expect(hoisted.verifyToken).toHaveBeenCalledTimes(1);
      expect(failedCallLogs()).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("reports a network failure as an outage and does not retry", async () => {
    hoisted.verifyToken.mockRejectedValue(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
      }),
    );

    const error = await verifyToken("token", options).catch((e) => e);

    expect(error).toBeInstanceOf(ExternalCallError);
    expect(error).toMatchObject({ kind: "network", attempts: 1 });
    expect(isClerkUnavailable(error)).toBe(true);
    expect(hoisted.verifyToken).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["DNS failure", "ENOTFOUND"],
    ["unreachable host", "EHOSTUNREACH"],
    ["unreachable network", "ENETUNREACH"],
    ["aborted connection", "ECONNABORTED"],
  ])("reports a %s as an outage without retrying", async (_name, code) => {
    hoisted.verifyToken.mockRejectedValue(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect"), { code }),
      }),
    );

    const error = await verifyToken("token", options).catch((e) => e);

    expect(isClerkUnavailable(error)).toBe(true);
    expect(clerkFailureKind(error)).toBe("network");
    expect(hoisted.verifyToken).toHaveBeenCalledTimes(1);
  });

  it("reports a JWKS response that is not JSON (a proxy error page) as an outage", async () => {
    const failure = new SyntaxError("Unexpected token '<'");
    hoisted.verifyToken.mockRejectedValue(failure);

    const error = await verifyToken("token", options).catch((e) => e);

    expect(error).toBe(failure);
    expect(isClerkUnavailable(error)).toBe(true);
    expect(clerkFailureKind(error)).toBe("jwks_unavailable");
  });

  it("keeps a token error that carries a reason as a bad token even if it is a SyntaxError", async () => {
    const failure = Object.assign(new SyntaxError("bad"), {
      reason: "token-invalid",
    });
    hoisted.verifyToken.mockRejectedValue(failure);

    const error = await verifyToken("token", options).catch((e) => e);

    expect(error).toBe(failure);
    expect(isClerkUnavailable(error)).toBe(false);
  });

  it("reports a JWKS load failure as an outage", async () => {
    const failure = Object.assign(new Error("Error loading Clerk JWKS"), {
      reason: "jwk-remote-failed-to-load",
    });
    hoisted.verifyToken.mockRejectedValue(failure);

    const error = await verifyToken("token", options).catch((e) => e);

    expect(error).toBe(failure);
    expect(isClerkUnavailable(error)).toBe(true);
    expect(clerkFailureKind(error)).toBe("jwks_unavailable");
    expect(failedCallLogs()).toHaveLength(1);
  });
});
