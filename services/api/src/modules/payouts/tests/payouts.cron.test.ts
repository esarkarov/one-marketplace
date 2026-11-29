import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  scheduled: [] as Array<() => Promise<void>>,
  destroy: vi.fn(),
  processDuePayouts: vi.fn(),
  loggerError: vi.fn(),
}));

const leader = vi.hoisted(() => ({
  names: [] as string[],
  ran: { current: true },
}));

vi.mock("@/infrastructure/utils/cron-leader.utils.js", () => ({
  runAsCronLeader: async (name: string, tick: () => Promise<unknown>) => {
    leader.names.push(name);
    if (!leader.ran.current) return { ran: false };
    return { ran: true, value: await tick() };
  },
}));

vi.mock("node-cron", () => ({
  default: {
    schedule: (_expression: string, task: () => Promise<void>) => {
      hoisted.scheduled.push(task);
      return { destroy: hoisted.destroy };
    },
  },
}));
vi.mock("@/modules/payouts/services/payouts.service.js", () => ({
  processDuePayouts: hoisted.processDuePayouts,
}));
vi.mock("@/config/logger.js", () => ({
  logger: {
    info: vi.fn().mockResolvedValue(undefined),
    error: hoisted.loggerError,
  },
}));

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const flush = async () => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const load = async () => {
  vi.resetModules();
  return import("@/modules/payouts/payouts.cron.js");
};

describe("payout cron in-flight tracking", () => {
  beforeEach(() => {
    hoisted.scheduled.length = 0;
    hoisted.destroy.mockReset();
    hoisted.processDuePayouts.mockReset();
    hoisted.loggerError.mockReset().mockResolvedValue(undefined);
  });

  it("resolves immediately when no run is in flight", async () => {
    const { startPayoutCron, waitForPayoutRun } = await load();
    startPayoutCron();
    await expect(waitForPayoutRun()).resolves.toBeUndefined();
  });

  it("waits for an in-flight run and clears it afterwards", async () => {
    const run = deferred();
    hoisted.processDuePayouts.mockReturnValueOnce(run.promise);
    const { startPayoutCron, waitForPayoutRun } = await load();
    startPayoutCron();

    const execution = hoisted.scheduled[0]!();
    let waited = false;
    const waiting = waitForPayoutRun().then(() => {
      waited = true;
    });
    await flush();
    expect(waited).toBe(false);

    run.resolve();
    await execution;
    await waiting;
    expect(waited).toBe(true);
    await expect(waitForPayoutRun()).resolves.toBeUndefined();
  });

  it("logs a failed run and still settles the wait", async () => {
    hoisted.processDuePayouts.mockRejectedValueOnce(new Error("boom"));
    const { startPayoutCron, waitForPayoutRun } = await load();
    startPayoutCron();

    await hoisted.scheduled[0]!();
    expect(hoisted.loggerError).toHaveBeenCalledTimes(1);
    await expect(waitForPayoutRun()).resolves.toBeUndefined();
  });

  it("stops scheduling on stop without touching the in-flight run", async () => {
    const run = deferred();
    hoisted.processDuePayouts.mockReturnValueOnce(run.promise);
    const { startPayoutCron, stopPayoutCron, waitForPayoutRun } = await load();
    startPayoutCron();
    const execution = hoisted.scheduled[0]!();

    await stopPayoutCron();
    expect(hoisted.destroy).toHaveBeenCalledTimes(1);

    let waited = false;
    const waiting = waitForPayoutRun().then(() => {
      waited = true;
    });
    await flush();
    expect(waited).toBe(false);
    run.resolve();
    await execution;
    await waiting;
  });
});

describe("payout cron leader", () => {
  beforeEach(() => {
    hoisted.scheduled.length = 0;
    hoisted.processDuePayouts.mockReset().mockResolvedValue({});
    hoisted.loggerError.mockReset().mockResolvedValue(undefined);
    leader.names.length = 0;
    leader.ran.current = true;
  });

  it("runs each tick through the cron leader as freelancer-payouts", async () => {
    const { startPayoutCron } = await load();
    startPayoutCron();

    await hoisted.scheduled[0]!();

    expect(leader.names).toEqual(["freelancer-payouts"]);
    expect(hoisted.processDuePayouts).toHaveBeenCalledTimes(1);
  });

  it("does not run payouts when the leader skips the tick", async () => {
    leader.ran.current = false;
    const { startPayoutCron } = await load();
    startPayoutCron();

    await hoisted.scheduled[0]!();

    expect(hoisted.processDuePayouts).not.toHaveBeenCalled();
    expect(hoisted.loggerError).not.toHaveBeenCalled();
  });
});
