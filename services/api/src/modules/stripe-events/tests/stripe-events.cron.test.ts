import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sweep: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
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

vi.mock("@/config/logger.js", () => ({
  logger: { info: mocks.info, error: mocks.error },
}));

vi.mock("@/modules/stripe-events/services/stripe-events.service.js", () => ({
  sweepProcessedStripeEvents: mocks.sweep,
}));

const { runStripeEventRetentionNow, waitForStripeEventRetentionRun } =
  await import("@/modules/stripe-events/stripe-events.cron.js");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.info.mockResolvedValue(undefined);
  mocks.error.mockResolvedValue(undefined);
});

describe("stripe event retention run", () => {
  it("logs how many processed events it pruned", async () => {
    mocks.sweep.mockResolvedValue(3);

    await runStripeEventRetentionNow();

    expect(mocks.info).toHaveBeenCalledWith({
      message: "Processed Stripe events pruned",
      eventName: "stripe.event.pruned",
      attributes: { "stripe_event.deleted": 3 },
    });
  });

  it("stays quiet when nothing was pruned", async () => {
    mocks.sweep.mockResolvedValue(0);

    await runStripeEventRetentionNow();

    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("logs a failed run with the error code and never throws", async () => {
    mocks.sweep.mockRejectedValue(
      Object.assign(new Error("secret detail"), { code: "57014" }),
    );

    await expect(runStripeEventRetentionNow()).resolves.toBeUndefined();

    expect(mocks.error).toHaveBeenCalledWith({
      message: "Stripe event retention run failed",
      eventName: "stripe.event.prune_failed",
      attributes: { "error.code": "57014" },
    });
  });

  it("does not start a second run while one is in flight", async () => {
    let release: (count: number) => void = () => undefined;
    mocks.sweep.mockReturnValue(
      new Promise<number>((resolve) => {
        release = resolve;
      }),
    );

    const first = runStripeEventRetentionNow();
    await runStripeEventRetentionNow();
    release(0);
    await first;
    await waitForStripeEventRetentionRun();

    expect(mocks.sweep).toHaveBeenCalledOnce();
  });
});

describe("stripe event retention cron leader", () => {
  beforeEach(() => {
    leader.names.length = 0;
    leader.ran.current = true;
  });

  it("runs each sweep through the cron leader as stripe-event-retention", async () => {
    mocks.sweep.mockResolvedValue(0);

    await runStripeEventRetentionNow();

    expect(leader.names).toEqual(["stripe-event-retention"]);
    expect(mocks.sweep).toHaveBeenCalledTimes(1);
  });

  it("neither sweeps nor logs when the leader skips the tick", async () => {
    leader.ran.current = false;

    await runStripeEventRetentionNow();

    expect(mocks.sweep).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });
});
