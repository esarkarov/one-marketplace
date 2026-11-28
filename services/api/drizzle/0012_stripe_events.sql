CREATE TABLE "stripe_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint" text NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'RECEIVED' NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "stripe_events_endpoint_event_id_unique" UNIQUE("endpoint","event_id"),
	CONSTRAINT "stripe_events_endpoint_check" CHECK ("stripe_events"."endpoint" IN ('CONNECTS', 'CONTRACTS', 'IDENTITY')),
	CONSTRAINT "stripe_events_status_check" CHECK ("stripe_events"."status" IN ('RECEIVED', 'PROCESSED', 'FAILED'))
);
--> statement-breakpoint
CREATE INDEX "stripe_events_processed_at_idx" ON "stripe_events" USING btree ("processed_at") WHERE "stripe_events"."status" = 'PROCESSED';