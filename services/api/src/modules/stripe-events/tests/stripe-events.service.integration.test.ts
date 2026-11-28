import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/config/logger.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/logger.js")>();
  return {
    ...original,
    logger: { ...original.logger, info: mocks.info, warn: mocks.warn },
  };
});

import { db, pool } from "@/database/client.js";
import { assertTestDatabase } from "@/test/setup/assert-test-database.js";
import { stripe_events } from "@/test/support/tables.js";
import {
  deleteStripeEventRows,
  resetStripeEventInboxMode,
  setStripeEventInboxMode,
  stripeEventRows,
  testStripeEventId,
} from "@/test/support/stripe-event-inbox.js";
import { ApiError } from "@/shared/errors/api-error.js";
import {
  handleStripeEventOnce,
  sweepProcessedStripeEvents,
} from "@/modules/stripe-events/services/stripe-events.service.js";
import type { MarkStripeEventProcessed } from "@/modules/stripe-events/types/stripe-events.types.js";

const PREFIX = "svc_it_";
const TYPE = "checkout.session.completed";

const newEvent = () => ({ id: testStripeEventId(PREFIX), type: TYPE });

const loggedEvents = () =>
  [...mocks.info.mock.calls, ...mocks.warn.mock.calls].map(
    (call) => (call[0] as { eventName: string }).eventName,
  );

beforeAll(async () => {
  assertTestDatabase(process.env.DATABASE_URL, process.env.POSTGRES_DB);
  await deleteStripeEventRows(PREFIX);
});

afterAll(async () => {
  resetStripeEventInboxMode();
  await deleteStripeEventRows(PREFIX);
  await pool.end();
});

beforeEach(() => {
  mocks.info.mockReset();
  mocks.info.mockResolvedValue(undefined);
  mocks.warn.mockReset();
  mocks.warn.mockResolvedValue(undefined);
});

afterEach(() => {
  resetStripeEventInboxMode();
});

describe("off", () => {
  it("runs the handler without a mark and records nothing", async () => {
    setStripeEventInboxMode("off");
    const event = newEvent();
    const handler = vi.fn().mockResolvedValue(undefined);

    await handleStripeEventOnce("CONNECTS", event, handler);
    await handleStripeEventOnce("CONNECTS", event, handler);

    expect(handler.mock.calls).toEqual([[undefined], [undefined]]);
    expect(await stripeEventRows([event.id])).toEqual([]);
  });
});

describe("shadow", () => {
  it("records the event, logs the duplicate and still handles every delivery", async () => {
    setStripeEventInboxMode("shadow");
    const event = newEvent();
    const handler = vi.fn().mockResolvedValue(undefined);

    await handleStripeEventOnce("CONNECTS", event, handler);
    await handleStripeEventOnce("CONNECTS", event, handler);

    expect(handler.mock.calls).toEqual([[undefined], [undefined]]);
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "PROCESSED", attempts: 1, processed: true },
    ]);
    expect(mocks.info).toHaveBeenCalledWith({
      message: "Stripe event would have been skipped.",
      eventName: "stripe.event.dedupe_hit",
      attributes: {
        "stripe.event_id": event.id,
        "stripe.event_type": TYPE,
        "stripe_event.endpoint": "CONNECTS",
        "stripe_event.mode": "shadow",
        "stripe_event.outcome": "processed",
      },
    });
  });

  it("records a failure with the error code only and rethrows", async () => {
    setStripeEventInboxMode("shadow");
    const event = newEvent();
    const failure = new ApiError(400, "metadata for someone@example.test");

    await expect(
      handleStripeEventOnce("CONTRACTS", event, () => Promise.reject(failure)),
    ).rejects.toBe(failure);

    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "FAILED", last_error: "BAD_REQUEST", processed: false },
    ]);
    expect(loggedEvents()).toEqual(["stripe.event.failed"]);
  });

  it("handles the event when the inbox insert fails", async () => {
    setStripeEventInboxMode("shadow");
    const handler = vi.fn().mockResolvedValue(undefined);

    await handleStripeEventOnce(
      "BROKEN" as unknown as "CONNECTS",
      newEvent(),
      handler,
    );

    expect(handler).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(loggedEvents()).toEqual(["stripe.event.inbox_unavailable"]);
  });
});

describe("on", () => {
  it("answers a redelivery of a PROCESSED event without handling it", async () => {
    setStripeEventInboxMode("on");
    const event = newEvent();
    const handler = vi.fn().mockResolvedValue(undefined);

    await handleStripeEventOnce("IDENTITY", event, handler);
    await handleStripeEventOnce("IDENTITY", event, handler);

    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]![0]).toEqual(expect.any(Function));
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "PROCESSED", attempts: 1 },
    ]);
    expect(loggedEvents()).toEqual(["stripe.event.dedupe_hit"]);
  });

  it("retries a FAILED event on redelivery", async () => {
    setStripeEventInboxMode("on");
    const event = newEvent();
    const handler = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("x"), { code: "ECONNRESET" }),
      )
      .mockResolvedValueOnce(undefined);

    await expect(
      handleStripeEventOnce("CONNECTS", event, handler),
    ).rejects.toThrow("x");
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "FAILED", last_error: "ECONNRESET" },
    ]);

    await handleStripeEventOnce("CONNECTS", event, handler);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "PROCESSED", attempts: 2, last_error: null },
    ]);
  });

  it("lets exactly one of two concurrent deliveries handle the event; the other answers 409", async () => {
    setStripeEventInboxMode("on");
    const event = newEvent();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handler = vi.fn(() => gate);

    const first = handleStripeEventOnce("CONTRACTS", event, handler);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());

    await expect(
      handleStripeEventOnce("CONTRACTS", event, handler),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "STRIPE_EVENT_IN_PROGRESS",
    });
    release();
    await first;

    expect(handler).toHaveBeenCalledOnce();
    expect(mocks.info).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "stripe.event.dedupe_hit",
        attributes: expect.objectContaining({
          "stripe_event.outcome": "in_progress",
        }),
      }),
    );
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "PROCESSED", attempts: 1 },
    ]);
  });

  it("commits the mark with the business transaction and rolls it back with it", async () => {
    setStripeEventInboxMode("on");
    const event = newEvent();

    await expect(
      handleStripeEventOnce("CONNECTS", event, async (markProcessed) => {
        await db.transaction(async (transaction) => {
          await markProcessed!(transaction);
          throw new Error("business write failed");
        });
      }),
    ).rejects.toThrow("business write failed");

    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "FAILED", processed: false },
    ]);

    const handler = vi.fn(async (markProcessed?: MarkStripeEventProcessed) => {
      await db.transaction(async (transaction) => {
        await markProcessed!(transaction);
      });
    });
    await handleStripeEventOnce("CONNECTS", event, handler);
    await handleStripeEventOnce("CONNECTS", event, handler);

    expect(handler).toHaveBeenCalledOnce();
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "PROCESSED", attempts: 2, processed: true },
    ]);
  });

  it("still marks the event after the handler when an in-transaction mark was rolled back and the handler returned", async () => {
    setStripeEventInboxMode("on");
    const event = newEvent();
    const handler = vi.fn(async (markProcessed?: MarkStripeEventProcessed) => {
      await db
        .transaction(async (transaction) => {
          await markProcessed!(transaction);
          throw new Error("commit failed");
        })
        .catch(() => undefined);
    });

    await handleStripeEventOnce("CONNECTS", event, handler);
    await handleStripeEventOnce("CONNECTS", event, handler);

    expect(handler).toHaveBeenCalledOnce();
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "PROCESSED", attempts: 1 },
    ]);
    expect(loggedEvents()).toEqual(["stripe.event.dedupe_hit"]);
  });

  it("rolls the business transaction back when another delivery took the claim over", async () => {
    setStripeEventInboxMode("on");
    const event = newEvent();
    const businessWrite = newEvent();

    await expect(
      handleStripeEventOnce("CONNECTS", event, async (markProcessed) => {
        await pool.query(
          "update stripe_events set attempts = attempts + 1 where event_id = $1",
          [event.id],
        );
        await db.transaction(async (transaction) => {
          await transaction.insert(stripe_events).values({
            endpoint: "IDENTITY",
            event_id: businessWrite.id,
            type: TYPE,
          });
          await markProcessed!(transaction);
        });
      }),
    ).rejects.toMatchObject({ name: "StripeEventClaimLostError" });

    expect(await stripeEventRows([businessWrite.id])).toEqual([]);
    expect(await stripeEventRows([event.id])).toMatchObject([
      { status: "RECEIVED", processed: false },
    ]);
    expect(loggedEvents()).toEqual([
      "stripe.event.claim_lost",
      "stripe.event.failed",
    ]);
  });

  it("answers 500 instead of handling when the inbox is unavailable", async () => {
    setStripeEventInboxMode("on");
    const handler = vi.fn();

    await expect(
      handleStripeEventOnce(
        "BROKEN" as unknown as "CONNECTS",
        newEvent(),
        handler,
      ),
    ).rejects.toBeDefined();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("sweepProcessedStripeEvents", () => {
  it("removes PROCESSED events older than 30 days and keeps recent ones", async () => {
    setStripeEventInboxMode("on");
    const old = newEvent();
    const recent = newEvent();
    for (const event of [old, recent]) {
      await handleStripeEventOnce("CONNECTS", event, async () => undefined);
    }
    await pool.query(
      "update stripe_events set processed_at = now() - interval '31 days' where event_id = $1",
      [old.id],
    );

    await sweepProcessedStripeEvents();

    expect(
      (await stripeEventRows([old.id, recent.id])).map((row) => row.event_id),
    ).toEqual([recent.id]);
  });
});
