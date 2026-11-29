import { act, waitFor } from "@testing-library/react";
import { useQueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";
import { useAccountGate, type AccountGateState } from "./account-gate-hooks";
import { queryKeys } from "./query-keys";
import { FakeServer, ok } from "./test/fake-server";
import { captured, mount } from "./test/render";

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
