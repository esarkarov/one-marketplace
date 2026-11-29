import { beforeEach, describe, expect, it, vi } from "vitest";
import { tryAdvisoryLock } from "@/database/advisory-lock.js";
import {
  CRON_JOB_NAMES,
  cronLockKey,
  runAsCronLeader,
  type CronJobName,
} from "./cron-leader.utils.js";

const logs = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/config/logger.js", () => ({ logger: logs }));

const NAME: CronJobName = "stripe-event-retention";

const lockIsFree = async (name: CronJobName): Promise<boolean> => {
  const probe = await tryAdvisoryLock(cronLockKey(name));
  await probe.release();
  return probe.acquired;
};

const eventNames = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.map(([entry]) => (entry as { eventName: string }).eventName);

beforeEach(() => {
  vi.clearAllMocks();
  for (const spy of Object.values(logs)) spy.mockResolvedValue(undefined);
});

describe("cronLockKey", () => {
  it("derives a stable signed 64-bit key from the job name", () => {
    expect(cronLockKey("freelancer-payouts")).toBe(
      cronLockKey("freelancer-payouts"),
    );
    expect(cronLockKey("freelancer-payouts")).toMatchInlineSnapshot(
      `-4130276097881577019n`,
    );
  });

  it("gives every real job name its own key", () => {
    const keys = CRON_JOB_NAMES.map(cronLockKey);
    expect(new Set(keys).size).toBe(CRON_JOB_NAMES.length);
    for (const key of keys) {
      expect(key >= -(2n ** 63n) && key < 2n ** 63n).toBe(true);
    }
  });
});

describe("runAsCronLeader against Postgres", () => {
  it("off runs the tick without taking a lock", async () => {
    const holder = await tryAdvisoryLock(cronLockKey(NAME));
    try {
      const tick = vi.fn().mockResolvedValue(7);

      await expect(
        runAsCronLeader(NAME, tick, { mode: "off" }),
      ).resolves.toEqual({ ran: true, value: 7 });
      expect(tick).toHaveBeenCalledTimes(1);
      expect(logs.warn).not.toHaveBeenCalled();
      expect(logs.info).not.toHaveBeenCalled();
    } finally {
      await holder.release();
    }
  });

  it("on holds the lock during the tick and releases it after", async () => {
    let heldDuringTick: boolean | undefined;
    const outcome = await runAsCronLeader(
      NAME,
      async () => {
        heldDuringTick = !(await lockIsFree(NAME));
        return "done";
      },
      { mode: "on" },
    );

    expect(outcome).toEqual({ ran: true, value: "done" });
    expect(heldDuringTick).toBe(true);
    expect(await lockIsFree(NAME)).toBe(true);
  });

  it("on skips the tick and logs when another connection holds the lock", async () => {
    const holder = await tryAdvisoryLock(cronLockKey(NAME));
    try {
      const tick = vi.fn();

      await expect(
        runAsCronLeader(NAME, tick, { mode: "on" }),
      ).resolves.toEqual({ ran: false });
      expect(tick).not.toHaveBeenCalled();
      expect(eventNames(logs.info)).toEqual(["cron.leader.skipped"]);
      expect(logs.info.mock.calls[0]![0]).toMatchObject({
        attributes: { "cron.job": NAME, "cron.leader_mode": "on" },
      });
    } finally {
      await holder.release();
    }
  });

  it("shadow still runs the tick and logs that it would have skipped", async () => {
    const holder = await tryAdvisoryLock(cronLockKey(NAME));
    try {
      const tick = vi.fn().mockResolvedValue(1);

      await expect(
        runAsCronLeader(NAME, tick, { mode: "shadow" }),
      ).resolves.toEqual({ ran: true, value: 1 });
      expect(tick).toHaveBeenCalledTimes(1);
      expect(eventNames(logs.warn)).toEqual(["cron.leader.skipped_would_have"]);
    } finally {
      await holder.release();
    }
  });

  it("shadow runs quietly when it obtains the lock", async () => {
    const tick = vi.fn().mockResolvedValue(1);

    await runAsCronLeader(NAME, tick, { mode: "shadow" });

    expect(tick).toHaveBeenCalledTimes(1);
    expect(logs.warn).not.toHaveBeenCalled();
    expect(await lockIsFree(NAME)).toBe(true);
  });

  it.each(["on", "shadow"] as const)(
    "%s releases the lock after the tick throws and rethrows the error",
    async (mode) => {
      const failure = new Error("tick failed");

      await expect(
        runAsCronLeader(NAME, () => Promise.reject(failure), { mode }),
      ).rejects.toBe(failure);
      expect(await lockIsFree(NAME)).toBe(true);
    },
  );
});

describe("runAsCronLeader when the lock cannot be checked", () => {
  const brokenLock = () =>
    vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" }),
      );

  it("on skips the tick", async () => {
    const tick = vi.fn();

    await expect(
      runAsCronLeader(NAME, tick, { mode: "on", tryLock: brokenLock() }),
    ).resolves.toEqual({ ran: false });
    expect(tick).not.toHaveBeenCalled();
    expect(logs.warn.mock.calls[0]![0]).toMatchObject({
      eventName: "cron.leader.lock_failed",
      attributes: { "error.code": "ECONNREFUSED" },
    });
  });

  it("shadow runs the tick", async () => {
    const tick = vi.fn().mockResolvedValue(2);

    await expect(
      runAsCronLeader(NAME, tick, { mode: "shadow", tryLock: brokenLock() }),
    ).resolves.toEqual({ ran: true, value: 2 });
    expect(eventNames(logs.warn)).toEqual(["cron.leader.lock_failed"]);
  });

  it("logs a lost lock connection", async () => {
    const tryLock = vi.fn(
      async (_key: bigint, options?: { onLost?: (error: Error) => void }) => {
        options?.onLost?.(
          Object.assign(new Error("terminated"), { code: "57P01" }),
        );
        return { acquired: true, release: async () => undefined };
      },
    );

    await runAsCronLeader(NAME, async () => undefined, {
      mode: "on",
      tryLock,
    });
    await vi.waitFor(() =>
      expect(eventNames(logs.error)).toEqual(["cron.leader.lock_lost"]),
    );
  });
});
