import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const stripe_events = pgTable(
  "stripe_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpoint: text("endpoint").notNull(),
    event_id: text("event_id").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().default("RECEIVED"),
    attempts: integer("attempts").notNull().default(1),
    received_at: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    claimed_at: timestamp("claimed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processed_at: timestamp("processed_at", { withTimezone: true }),
    last_error: text("last_error"),
  },
  (table) => [
    check(
      "stripe_events_endpoint_check",
      sql`${table.endpoint} IN ('CONNECTS', 'CONTRACTS', 'IDENTITY')`,
    ),
    check(
      "stripe_events_status_check",
      sql`${table.status} IN ('RECEIVED', 'PROCESSED', 'FAILED')`,
    ),
    unique("stripe_events_endpoint_event_id_unique").on(
      table.endpoint,
      table.event_id,
    ),
    index("stripe_events_processed_at_idx")
      .on(table.processed_at)
      .where(sql`${table.status} = 'PROCESSED'`),
  ],
);
