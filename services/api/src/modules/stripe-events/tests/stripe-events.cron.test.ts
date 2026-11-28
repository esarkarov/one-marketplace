import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sweep: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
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
