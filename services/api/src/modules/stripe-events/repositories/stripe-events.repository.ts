import { and, asc, eq, lt, or, sql } from "drizzle-orm";
import type { DbExecutor } from "@/database/database.types.js";
import { stripe_events } from "@/modules/stripe-events/models/stripe-events.model.js";
import type {
  StripeEventClaim,
  StripeEventRef,
} from "@/modules/stripe-events/types/stripe-events.types.js";

const olderThan = (ms: number) =>
  sql`now() - (${ms} * interval '1 millisecond')`;

const sameEvent = (ref: Pick<StripeEventRef, "endpoint" | "eventId">) =>
  and(
    eq(stripe_events.endpoint, ref.endpoint),
    eq(stripe_events.event_id, ref.eventId),
  );

export const claimStripeEvent = async (
  executor: DbExecutor,
  ref: StripeEventRef,
  leaseMs: number,
): Promise<StripeEventClaim | undefined> => {
  const [row] = await executor
    .insert(stripe_events)
    .values({
      endpoint: ref.endpoint,
      event_id: ref.eventId,
      type: ref.type,
    })
    .onConflictDoUpdate({
      target: [stripe_events.endpoint, stripe_events.event_id],
      set: {
        status: "RECEIVED",
        attempts: sql`${stripe_events.attempts} + 1`,
        claimed_at: sql`now()`,
      },
      setWhere: or(
        eq(stripe_events.status, "FAILED"),
        and(
          eq(stripe_events.status, "RECEIVED"),
          lt(stripe_events.claimed_at, olderThan(leaseMs)),
        ),
      ),
    })
    .returning({ attempts: stripe_events.attempts });
  return row;
};

export const findStripeEventStatus = async (
  executor: DbExecutor,
  ref: Pick<StripeEventRef, "endpoint" | "eventId">,
): Promise<string | undefined> => {
  const [row] = await executor
    .select({ status: stripe_events.status })
    .from(stripe_events)
    .where(sameEvent(ref));
  return row?.status;
};

export const markStripeEventProcessed = (
  executor: DbExecutor,
  ref: Pick<StripeEventRef, "endpoint" | "eventId">,
  claim: StripeEventClaim,
) =>
  executor
    .update(stripe_events)
    .set({ status: "PROCESSED", processed_at: sql`now()`, last_error: null })
    .where(
      and(
        sameEvent(ref),
        eq(stripe_events.status, "RECEIVED"),
        eq(stripe_events.attempts, claim.attempts),
      ),
    )
    .returning({ id: stripe_events.id });

export const markStripeEventFailed = (
  executor: DbExecutor,
  ref: Pick<StripeEventRef, "endpoint" | "eventId">,
  claim: StripeEventClaim,
  lastError: string,
) =>
  executor
    .update(stripe_events)
    .set({ status: "FAILED", last_error: lastError })
    .where(
      and(
        sameEvent(ref),
        eq(stripe_events.status, "RECEIVED"),
        eq(stripe_events.attempts, claim.attempts),
      ),
    )
    .returning({ id: stripe_events.id });

export const deleteProcessedStripeEvents = async (
  executor: DbExecutor,
  olderThanMs: number,
  limit: number,
): Promise<number> => {
  const doomed = executor
    .select({ id: stripe_events.id })
    .from(stripe_events)
    .where(
      and(
        eq(stripe_events.status, "PROCESSED"),
        lt(stripe_events.processed_at, olderThan(olderThanMs)),
      ),
    )
    .orderBy(asc(stripe_events.processed_at), asc(stripe_events.id))
    .limit(limit);
  const result = await executor.execute(sql`
    WITH doomed AS MATERIALIZED (${doomed})
    DELETE FROM stripe_events
    USING doomed
    WHERE stripe_events.id = doomed.id
  `);
  return result.rowCount ?? 0;
};
