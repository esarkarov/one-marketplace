import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/database/client.js";
import { assertTestDatabase } from "@/test/setup/assert-test-database.js";
import {
  deleteStripeEventRows,
  stripeEventRows,
  testStripeEventId,
} from "@/test/support/stripe-event-inbox.js";
import {
  claimStripeEvent,
  deleteProcessedStripeEvents,
  findStripeEventStatus,
  markStripeEventFailed,
  markStripeEventProcessed,
} from "@/modules/stripe-events/repositories/stripe-events.repository.js";
import type { StripeEventRef } from "@/modules/stripe-events/types/stripe-events.types.js";

const PREFIX = "repo_it_";
const LEASE_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;

const ref = (
  endpoint: StripeEventRef["endpoint"] = "CONNECTS",
  eventId = testStripeEventId(PREFIX),
): StripeEventRef => ({
  endpoint,
  eventId,
  type: "checkout.session.completed",
});

const backdate = async (
  eventId: string,
  column: "claimed_at" | "processed_at",
  ms: number,
) => {
  await pool.query(
    `update stripe_events set ${column} = now() - ($2 * interval '1 millisecond') where event_id = $1`,
    [eventId, ms],
  );
};

beforeAll(async () => {
  assertTestDatabase(process.env.DATABASE_URL, process.env.POSTGRES_DB);
  await deleteStripeEventRows(PREFIX);
});

afterAll(async () => {
  await deleteStripeEventRows(PREFIX);
  await pool.end();
});

describe("claimStripeEvent", () => {
  it("inserts a RECEIVED row once and refuses a second claim inside the lease", async () => {
    const event = ref();

    const first = await claimStripeEvent(db, event, LEASE_MS);
    const second = await claimStripeEvent(db, event, LEASE_MS);

    expect(first).toEqual({ attempts: 1 });
    expect(second).toBeUndefined();
    expect(await stripeEventRows([event.eventId])).toEqual([
      {
        endpoint: "CONNECTS",
        event_id: event.eventId,
        type: "checkout.session.completed",
        status: "RECEIVED",
        attempts: 1,
        processed: false,
        last_error: null,
      },
    ]);
  });

  it("gives exactly one of many concurrent claims of the same event", async () => {
    const event = ref();

    const claims = await Promise.all(
      Array.from({ length: 8 }, () => claimStripeEvent(db, event, LEASE_MS)),
    );

    expect(claims.filter(Boolean)).toEqual([{ attempts: 1 }]);
    expect(await stripeEventRows([event.eventId])).toHaveLength(1);
  });

  it("keeps the same event id apart per endpoint", async () => {
    const eventId = testStripeEventId(PREFIX);

    const connects = await claimStripeEvent(
      db,
      ref("CONNECTS", eventId),
      LEASE_MS,
    );
    const contracts = await claimStripeEvent(
      db,
      ref("CONTRACTS", eventId),
      LEASE_MS,
    );

    expect([connects, contracts]).toEqual([{ attempts: 1 }, { attempts: 1 }]);
    expect(
      (await stripeEventRows([eventId])).map((row) => row.endpoint),
    ).toEqual(["CONNECTS", "CONTRACTS"]);
  });

  it("reclaims a FAILED event and counts the attempt", async () => {
    const event = ref();
    const claim = await claimStripeEvent(db, event, LEASE_MS);
    await markStripeEventFailed(db, event, claim!, "BAD_REQUEST");

    const retry = await claimStripeEvent(db, event, LEASE_MS);

    expect(retry).toEqual({ attempts: 2 });
    expect(await stripeEventRows([event.eventId])).toMatchObject([
      { status: "RECEIVED", attempts: 2, last_error: "BAD_REQUEST" },
    ]);
  });

  it("reclaims a RECEIVED event only after its lease expired", async () => {
    const event = ref();
    await claimStripeEvent(db, event, LEASE_MS);
    await backdate(event.eventId, "claimed_at", LEASE_MS + 1_000);

    expect(await claimStripeEvent(db, event, LEASE_MS)).toEqual({
      attempts: 2,
    });
  });

  it("never reclaims a PROCESSED event, whatever its age", async () => {
    const event = ref();
    const claim = await claimStripeEvent(db, event, LEASE_MS);
    await markStripeEventProcessed(db, event, claim!);
    await backdate(event.eventId, "claimed_at", 10 * DAY_MS);

    expect(await claimStripeEvent(db, event, LEASE_MS)).toBeUndefined();
    expect(await findStripeEventStatus(db, event)).toBe("PROCESSED");
  });
});

describe("guarded marks", () => {
  it("ignore a stale claim after another delivery took the event over", async () => {
    const event = ref();
    const stale = await claimStripeEvent(db, event, LEASE_MS);
    await backdate(event.eventId, "claimed_at", LEASE_MS + 1_000);
    const current = await claimStripeEvent(db, event, LEASE_MS);

    expect(await markStripeEventProcessed(db, event, stale!)).toEqual([]);
    expect(await markStripeEventFailed(db, event, stale!, "X")).toEqual([]);
    expect(await markStripeEventProcessed(db, event, current!)).toHaveLength(1);
    expect(await stripeEventRows([event.eventId])).toMatchObject([
      { status: "PROCESSED", attempts: 2, processed: true, last_error: null },
    ]);
  });

  it("do not turn a PROCESSED event into FAILED", async () => {
    const event = ref();
    const claim = await claimStripeEvent(db, event, LEASE_MS);
    await markStripeEventProcessed(db, event, claim!);

    expect(await markStripeEventFailed(db, event, claim!, "X")).toEqual([]);
    expect(await findStripeEventStatus(db, event)).toBe("PROCESSED");
  });
});

describe("deleteProcessedStripeEvents", () => {
  it("deletes only PROCESSED rows older than the window, in bounded batches", async () => {
    const old = [ref(), ref(), ref()];
    const recent = ref();
    const oldFailed = ref();
    const oldReceived = ref();
    for (const event of [...old, recent]) {
      const claim = await claimStripeEvent(db, event, LEASE_MS);
      await markStripeEventProcessed(db, event, claim!);
    }
    const failedClaim = await claimStripeEvent(db, oldFailed, LEASE_MS);
    await markStripeEventFailed(db, oldFailed, failedClaim!, "X");
    await claimStripeEvent(db, oldReceived, LEASE_MS);
    for (const event of old) {
      await backdate(event.eventId, "processed_at", 40 * DAY_MS);
    }
    await backdate(oldFailed.eventId, "claimed_at", 40 * DAY_MS);
    await backdate(oldReceived.eventId, "claimed_at", 40 * DAY_MS);

    const firstBatch = await deleteProcessedStripeEvents(db, 30 * DAY_MS, 2);
    const remaining = await deleteProcessedStripeEvents(db, 30 * DAY_MS, 500);

    expect(firstBatch).toBe(2);
    expect(remaining).toBe(1);
    expect(
      (
        await stripeEventRows(
          [...old, recent, oldFailed, oldReceived].map((e) => e.eventId),
        )
      )
        .map((row) => row.status)
        .sort(),
    ).toEqual(["FAILED", "PROCESSED", "RECEIVED"]);
  });
});
