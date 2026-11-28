import type { DbExecutor } from "@/database/database.types.js";
import type { STRIPE_EVENT_ENDPOINTS } from "@/modules/stripe-events/constants/stripe-events.constants.js";

export type StripeEventEndpoint = (typeof STRIPE_EVENT_ENDPOINTS)[number];

export type StripeEventStatus = "RECEIVED" | "PROCESSED" | "FAILED";

export type StripeEventDuplicate = "processed" | "in_progress";

export type MarkStripeEventProcessed = (executor: DbExecutor) => Promise<void>;

export type StripeEventHandler = (
  markProcessed: MarkStripeEventProcessed | undefined,
) => Promise<void>;

export interface StripeEventRef {
  endpoint: StripeEventEndpoint;
  eventId: string;
  type: string;
}

export interface StripeEventClaim {
  attempts: number;
}

export interface VerifiedStripeEvent {
  id: string;
  type: string;
}
