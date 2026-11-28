import { randomUUID } from "node:crypto";
import { env } from "@/config/env.js";
import { pool } from "@/database/client.js";

export type TestStripeEventInboxMode = "off" | "shadow" | "on";

export const STRIPE_EVENT_INBOX_MODES: TestStripeEventInboxMode[] = [
  "off",
  "shadow",
  "on",
];

interface MutableInboxEnv {
  stripeEventInboxMode: TestStripeEventInboxMode;
}

const mutableEnv: MutableInboxEnv = env;
const original = env.stripeEventInboxMode;

export const setStripeEventInboxMode = (
  mode: TestStripeEventInboxMode,
): void => {
  mutableEnv.stripeEventInboxMode = mode;
};

export const resetStripeEventInboxMode = (): void => {
  mutableEnv.stripeEventInboxMode = original;
};

export const testStripeEventId = (prefix: string): string =>
  `evt_${prefix}${randomUUID()}`;

export interface TestStripeEventRow {
  endpoint: string;
  event_id: string;
  type: string;
  status: string;
  attempts: number;
  processed: boolean;
  last_error: string | null;
}

export const stripeEventRows = async (
  eventIds: string[],
): Promise<TestStripeEventRow[]> =>
  (
    await pool.query<TestStripeEventRow>(
      "select endpoint, event_id, type, status, attempts, processed_at is not null as processed, last_error from stripe_events where event_id = any($1::text[]) order by endpoint, event_id",
      [eventIds],
    )
  ).rows;

export const deleteStripeEventRows = async (prefix: string): Promise<void> => {
  await pool.query("delete from stripe_events where event_id like $1", [
    `evt_${prefix}%`,
  ]);
};
