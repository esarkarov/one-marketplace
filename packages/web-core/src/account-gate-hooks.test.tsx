import { act, waitFor } from "@testing-library/react";
import { useQueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useAccountGate,
  useSessionAccountGate,
  type AccountGateState,
  type SessionAccountGateState,
} from "./account-gate-hooks";
import { queryKeys } from "./query-keys";
import { FakeServer, ok } from "./test/fake-server";
import { TOKEN, captured, mount } from "./test/render";

const SESSION_KEY = [...queryKeys.root, "session-probe"];
const STATUS_PATH = "/api/v1/auth/status";

let latest: AccountGateState;
const actions: string[] = [];

const Probe = () => {
  useQueryClient().setQueryDefaults(queryKeys.auth("client"), {
    retryDelay: 0,
  });
  latest = useAccountGate({
    expectedRole: "client",
    onboardingPath: "/profile/edit",
    pathname: "/jobs",
  });
  actions.push(latest.decision.action);
  return <p data-testid="action">{latest.decision.action}</p>;
};

const respond = (status: number, code: string) =>
  new Response(
    JSON.stringify({
      success: false,
      message: "Internal server error.",
      code,
      requestId: "req-7",
    }),
    { status, headers: { "content-type": "application/json" } },
  );

const mountWith = (status: number, code: string) => {
  const server = new FakeServer();
  server.on("GET", STATUS_PATH, () => respond(status, code));
  const view = mount(<Probe />, { server });
  captured.queryClient?.setQueryData(SESSION_KEY, "kept");
  return view;
};

const sessionData = () => captured.queryClient?.getQueryData(SESSION_KEY);

beforeEach(() => {
  actions.length = 0;
});

describe("useAccountGate", () => {
  it("keeps the session on a 503 and shows the retryable unavailable state", async () => {
    const { server, getByTestId } = mountWith(503, "SERVICE_UNAVAILABLE");
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("error"),
    );

    expect(latest.decision).toEqual({
      action: "error",
      outcome: { kind: "unavailable", requestId: "req-7" },
    });
    expect(server.count("GET", STATUS_PATH)).toBe(3);
    expect(actions).not.toContain("redirect-landing");
    expect(actions).not.toContain("redirect");
    expect(sessionData()).toBe("kept");

    server.on("GET", STATUS_PATH, () =>
      ok({
        role: "client",
        accountExists: true,
        accountId: "11111111-1111-4111-8111-111111111111",
        isOnboarded: true,
      }),
    );
    act(() => latest.retry());
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("allow"),
    );
    expect(actions).not.toContain("redirect-landing");
    expect(sessionData()).toBe("kept");
  });

  it("keeps the session on a 500 and shows the generic retryable state", async () => {
    const { getByTestId } = mountWith(500, "INTERNAL_ERROR");
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("error"),
    );

    expect(latest.decision).toEqual({
      action: "error",
      outcome: { kind: "server", requestId: "req-7" },
    });
    expect(actions).not.toContain("redirect-landing");
    expect(sessionData()).toBe("kept");
  });

  it("sends a 401 to the landing page without retrying", async () => {
    const { server, getByTestId } = mountWith(401, "UNAUTHORIZED");
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("redirect-landing"),
    );
    expect(server.count("GET", STATUS_PATH)).toBe(1);
  });
});

const ONBOARDED = {
  role: "client",
  accountExists: true,
  accountId: "11111111-1111-4111-8111-111111111111",
  isOnboarded: true,
};

let session: SessionAccountGateState;
const sessionActions: string[] = [];
let freshTokens = 0;
const getFreshToken = vi.fn(async () => {
  freshTokens += 1;
  return `fresh-${freshTokens}`;
});

const SessionProbe = () => {
  useQueryClient().setQueryDefaults(queryKeys.auth("client"), {
    retryDelay: 0,
  });
  session = useSessionAccountGate({
    expectedRole: "client",
    onboardingPath: "/profile/edit",
    pathname: "/jobs",
    getFreshToken,
  });
  sessionActions.push(session.decision.action);
  return <p data-testid="action">{session.decision.action}</p>;
};

const mountSession = (...replies: Array<() => Response>) => {
  const server = new FakeServer();
  let index = 0;
  server.on("GET", STATUS_PATH, async () => {
    const reply = replies[Math.min(index, replies.length - 1)]!;
    index += 1;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return reply();
  });
  const view = mount(<SessionProbe />, { server });
  captured.queryClient?.setQueryData(SESSION_KEY, "kept");
  return view;
};

const statusCalls = (server: FakeServer) =>
  server.calls.filter((call) => call.path === STATUS_PATH);

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const unauthorized = () => respond(401, "UNAUTHORIZED");

describe("useSessionAccountGate", () => {
  beforeEach(() => {
    sessionActions.length = 0;
    freshTokens = 0;
    getFreshToken.mockClear();
  });

  it("recovers from one 401 with a fresh token and no visible change", async () => {
    const { server, getByTestId } = mountSession(unauthorized, () =>
      ok(ONBOARDED),
    );
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("allow"),
    );
    await settle();

    const calls = statusCalls(server);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[1]!.headers.get("authorization")).toBe("Bearer fresh-1");
    expect(getFreshToken).toHaveBeenCalledTimes(1);
    expect(new Set(sessionActions)).toEqual(new Set(["wait", "allow"]));
  });

  it("answers signed-out after two 401s without redirecting", async () => {
    const { server, getByTestId } = mountSession(unauthorized);
    await waitFor(() =>
      expect(statusCalls(server).length).toBeGreaterThanOrEqual(2),
    );
    await settle();
    expect(statusCalls(server)).toHaveLength(2);

    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("signed-out"),
    );
    expect(session.decision).toEqual({
      action: "signed-out",
      requestId: "req-7",
    });
    expect(statusCalls(server)).toHaveLength(2);
    expect(sessionActions).not.toContain("redirect-landing");
    expect(sessionActions).not.toContain("redirect");
    expect(sessionData()).toBe("kept");
  });

  it("try again fetches once more with a fresh token", async () => {
    const { server, getByTestId } = mountSession(
      unauthorized,
      unauthorized,
      () => ok(ONBOARDED),
    );
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("signed-out"),
    );

    act(() => session.retry());
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("allow"),
    );
    await settle();

    const calls = statusCalls(server);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.headers.get("authorization")).toBe("Bearer fresh-2");
    expect(getFreshToken).toHaveBeenCalledTimes(2);
    expect(sessionActions).not.toContain("redirect-landing");
  });

  it("try again that still gets a 401 stays signed out after one request", async () => {
    const { server, getByTestId } = mountSession(unauthorized);
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("signed-out"),
    );

    act(() => session.retry());
    await waitFor(() => expect(statusCalls(server)).toHaveLength(3));
    await settle();

    expect(statusCalls(server)).toHaveLength(3);
    expect(session.decision.action).toBe("signed-out");
    expect(sessionActions).not.toContain("redirect-landing");
  });

  it("keeps the 503 unavailable behaviour without a fresh token", async () => {
    const { server, getByTestId } = mountSession(() =>
      respond(503, "SERVICE_UNAVAILABLE"),
    );
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("error"),
    );

    expect(session.decision).toEqual({
      action: "error",
      outcome: { kind: "unavailable", requestId: "req-7" },
    });
    expect(statusCalls(server)).toHaveLength(3);
    expect(getFreshToken).not.toHaveBeenCalled();
    expect(sessionActions).not.toContain("redirect-landing");
    expect(sessionActions).not.toContain("signed-out");
    expect(sessionData()).toBe("kept");
  });

  it("keeps the 500 generic behaviour without a fresh token", async () => {
    const { getByTestId } = mountSession(() => respond(500, "INTERNAL_ERROR"));
    await waitFor(() =>
      expect(getByTestId("action").textContent).toBe("error"),
    );

    expect(session.decision).toEqual({
      action: "error",
      outcome: { kind: "server", requestId: "req-7" },
    });
    expect(getFreshToken).not.toHaveBeenCalled();
    expect(sessionActions).not.toContain("redirect-landing");
    expect(sessionData()).toBe("kept");
  });
});
