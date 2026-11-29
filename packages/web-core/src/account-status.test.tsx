import { act, waitFor } from "@testing-library/react";
import { useQueryClient } from "@tanstack/react-query";
import { createApiClient } from "@onemarketplace/api-client";
import { QueryClient } from "@tanstack/react-query";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAccount, type Account } from "./account";
import { fetchAccountStatus, registerFreshTokenGetter } from "./account-status";
import {
  useSessionAccountGate,
  type SessionAccountGateState,
} from "./account-gate-hooks";
import { queryKeys } from "./query-keys";
import { FakeServer, ok } from "./test/fake-server";
import { TOKEN, captured, mount } from "./test/render";

const STATUS_PATH = "/api/v1/auth/status";
const MEMBERSHIP_PATH = "/api/v1/agency/membership";

const status = (role: "client" | "freelancer") => () =>
  ok({
    role,
    accountExists: true,
    accountId: "11111111-1111-4111-8111-111111111111",
    isOnboarded: true,
  });

const respond = (code: number) => () =>
  new Response(
    JSON.stringify({
      success: false,
      message: "Authentication token is invalid or expired.",
      code: code === 401 ? "UNAUTHORIZED" : "SERVICE_UNAVAILABLE",
      requestId: "req-5",
    }),
    { status: code, headers: { "content-type": "application/json" } },
  );

const unauthorized = respond(401);
const unavailable = respond(503);

let gate: SessionAccountGateState;
let account: Account;
const gateActions: string[] = [];
const accountStatuses: string[] = [];
let freshTokens = 0;
const getFreshToken = vi.fn(async () => {
  freshTokens += 1;
  return `fresh-${freshTokens}`;
});

const Probe = ({ role }: { role: "client" | "freelancer" }) => {
  const queryClient = useQueryClient();
  queryClient.setQueryDefaults(queryKeys.root, { retryDelay: 0 });
  gate = useSessionAccountGate({
    expectedRole: role,
    onboardingPath: "/profile/edit",
    pathname: "/jobs",
    getFreshToken,
  });
  gateActions.push(gate.decision.action);
  return gate.decision.action === "allow" ? <AccountProbe /> : null;
};

const AccountProbe = () => {
  account = useAccount();
  accountStatuses.push(account.status);
  return null;
};

const replying = (
  server: FakeServer,
  path: string,
  replies: Array<() => Response>,
) => {
  let index = 0;
  server.on("GET", path, async () => {
    const reply = replies[Math.min(index, replies.length - 1)]!;
    index += 1;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return reply();
  });
};

const mountGate = (...replies: Array<() => Response>) => {
  const server = new FakeServer();
  replying(server, STATUS_PATH, replies);
  return mount(<Probe role="client" />, { server });
};

const statusCalls = (server: FakeServer) =>
  server.calls.filter((call) => call.path === STATUS_PATH);

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const loaded = async (server: FakeServer) => {
  await waitFor(() => expect(account?.status).toBe("ready"));
  expect(statusCalls(server)).toHaveLength(1);
  gateActions.length = 0;
  accountStatuses.length = 0;
};

const refetchThroughAccount = () =>
  act(async () => {
    await captured.queryClient?.invalidateQueries({
      queryKey: queryKeys.auth("client"),
      refetchType: "none",
    });
    await account.refetch();
  });

beforeEach(() => {
  gateActions.length = 0;
  accountStatuses.length = 0;
  freshTokens = 0;
  getFreshToken.mockClear();
  account = undefined as unknown as Account;
});

describe("shared account-status fetch", () => {
  it("retries a stale-token 401 on a useAccount refetch once with a fresh token", async () => {
    const { server } = mountGate(
      status("client"),
      unauthorized,
      status("client"),
    );
    await loaded(server);

    await refetchThroughAccount();
    await settle();

    const calls = statusCalls(server);
    expect(calls).toHaveLength(3);
    expect(calls[1]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[2]!.headers.get("authorization")).toBe("Bearer fresh-1");
    expect(getFreshToken).toHaveBeenCalledTimes(1);
    expect(new Set(gateActions)).toEqual(new Set(["allow"]));
    expect(new Set(accountStatuses)).toEqual(new Set(["ready"]));
  });

  it("reaches the signed-out decision on a double 401 from that refetch", async () => {
    const { server } = mountGate(status("client"), unauthorized);
    await loaded(server);

    await refetchThroughAccount();
    await waitFor(() => expect(gate.decision.action).toBe("signed-out"));
    await settle();

    expect(statusCalls(server)).toHaveLength(3);
    expect(gate.decision).toEqual({ action: "signed-out", requestId: "req-5" });
    expect(gateActions).not.toContain("redirect-landing");
    expect(getFreshToken).toHaveBeenCalledTimes(1);
  });

  it("does not repeat the fresh-token retry when the fresh attempt gets a 503", async () => {
    const { server } = mountGate(unauthorized, unavailable, status("client"));
    await waitFor(() => expect(gate.decision.action).toBe("allow"));
    await settle();

    const calls = statusCalls(server);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.headers.get("authorization")).toBe("Bearer fresh-1");
    expect(getFreshToken).toHaveBeenCalledTimes(1);
  });

  it("keeps TanStack's normal 5xx retries after a fresh attempt", async () => {
    const { server } = mountGate(unauthorized, unavailable);
    await waitFor(() => expect(gate.decision.action).toBe("error"));
    await settle();

    const calls = statusCalls(server);
    expect(calls).toHaveLength(4);
    expect(
      calls.slice(1).map((call) => call.headers.get("authorization")),
    ).toEqual(["Bearer fresh-1", "Bearer fresh-1", "Bearer fresh-1"]);
    expect(getFreshToken).toHaveBeenCalledTimes(1);
    expect(gate.decision).toEqual({
      action: "error",
      outcome: { kind: "unavailable", requestId: "req-5" },
    });
  });

  it("never calls the token getter for unrelated queries", async () => {
    const server = new FakeServer();
    replying(server, STATUS_PATH, [status("freelancer")]);
    replying(server, MEMBERSHIP_PATH, [unauthorized]);
    mount(<Probe role="freelancer" />, {
      server,
      role: "freelancer",
      scope: "agency",
    });

    await waitFor(() => expect(account?.status).toBe("error"));
    await settle();

    expect(server.count("GET", MEMBERSHIP_PATH)).toBe(1);
    expect(statusCalls(server)).toHaveLength(1);
    expect(getFreshToken).not.toHaveBeenCalled();
  });

  it("leaves useAccount without the gate on a single request", async () => {
    const server = new FakeServer();
    replying(server, STATUS_PATH, [unauthorized]);
    mount(<AccountProbe />, { server });

    await waitFor(() => expect(account?.status).toBe("error"));
    await settle();

    expect(statusCalls(server)).toHaveLength(1);
    expect(getFreshToken).not.toHaveBeenCalled();
  });
});

describe("account-status registry", () => {
  const config = {
    role: "client" as const,
    scope: undefined,
    baseUrl: "http://api.test/api/v1",
  };

  const setup = (...replies: Array<() => Response>) => {
    const server = new FakeServer();
    replying(server, STATUS_PATH, replies);
    vi.stubGlobal("fetch", server.fetch);
    const api = createApiClient({
      baseUrl: config.baseUrl,
      getToken: async () => TOKEN,
      getRole: () => "client",
    });
    let signalReads = 0;
    const signal = new AbortController().signal;
    const context = {
      get signal() {
        signalReads += 1;
        return signal;
      },
    };
    const queryClient = new QueryClient();
    const run = () => fetchAccountStatus({ api, config, queryClient, context });
    return { server, queryClient, run, reads: () => signalReads };
  };

  const ref = (token: string) => ({ current: vi.fn(async () => token) });

  it("keeps the old single request and never reads the signal without a gate", async () => {
    const { server, run, reads } = setup(unauthorized);
    await expect(run()).rejects.toMatchObject({ status: 401 });
    expect(statusCalls(server)).toHaveLength(1);
    expect(reads()).toBe(0);
  });

  it("keeps the earlier gate's getter when a later gate unmounts", async () => {
    const { server, queryClient, run } = setup(unauthorized, status("client"));
    const first = ref("first");
    const second = ref("second");
    registerFreshTokenGetter(queryClient, first);
    const unregisterSecond = registerFreshTokenGetter(queryClient, second);
    unregisterSecond();

    await run();
    expect(statusCalls(server)[1]!.headers.get("authorization")).toBe(
      "Bearer first",
    );
    expect(first.current).toHaveBeenCalledTimes(1);
    expect(second.current).not.toHaveBeenCalled();
  });

  it("drops the retry once every gate has unmounted", async () => {
    const { server, queryClient, run } = setup(unauthorized);
    const only = ref("only");
    registerFreshTokenGetter(queryClient, only)();

    await expect(run()).rejects.toMatchObject({ status: 401 });
    expect(statusCalls(server)).toHaveLength(1);
    expect(only.current).not.toHaveBeenCalled();
  });

  it("reads the getter at 401 time, not at fetch start", async () => {
    const { server, queryClient, run } = setup(unauthorized, status("client"));
    const getter = ref("old");
    registerFreshTokenGetter(queryClient, getter);
    const pending = run();
    getter.current = vi.fn(async () => "new");

    await pending;
    expect(statusCalls(server)[1]!.headers.get("authorization")).toBe(
      "Bearer new",
    );
  });

  it("surfaces a rejecting getter after one request", async () => {
    const { server, queryClient, run } = setup(unauthorized);
    registerFreshTokenGetter(queryClient, {
      current: async () => {
        throw new Error("clerk unavailable");
      },
    });

    await expect(run()).rejects.toThrow("clerk unavailable");
    expect(statusCalls(server)).toHaveLength(1);
  });
});

describe("account-status in StrictMode", () => {
  beforeEach(() => {
    freshTokens = 0;
    getFreshToken.mockClear();
  });

  it("keeps the getter registered through the double effects", async () => {
    const server = new FakeServer();
    replying(server, STATUS_PATH, [unauthorized, status("client")]);
    mount(
      <StrictMode>
        <Probe role="client" />
      </StrictMode>,
      { server },
    );

    await waitFor(() => expect(gate.decision.action).toBe("allow"));
    await settle();

    expect(statusCalls(server)).toHaveLength(2);
    expect(statusCalls(server)[1]!.headers.get("authorization")).toBe(
      "Bearer fresh-1",
    );
    expect(getFreshToken).toHaveBeenCalledTimes(1);
  });
});
