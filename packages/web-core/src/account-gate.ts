import { isApiError } from "@onemarketplace/api-client";
import { classifyApiError, type ApiErrorOutcome } from "./api-errors";

export interface GateAuthStatus {
  role: "client" | "freelancer";
  accountExists: boolean;
  isOnboarded: boolean;
}

export interface GateInput {
  status: "pending" | "error" | "success";
  auth: GateAuthStatus | null | undefined;
  pathname: string;
  expectedRole: GateAuthStatus["role"];
  onboardingPath: string;
}

export type GateDecision =
  | { action: "wait" }
  | { action: "allow" }
  | { action: "redirect-landing" }
  | { action: "redirect"; to: string };

export const decideAccountGate = ({
  status,
  auth,
  pathname,
  expectedRole,
  onboardingPath,
}: GateInput): GateDecision => {
  if (status === "error") return { action: "redirect-landing" };
  if (status === "pending" || !auth) return { action: "wait" };
  if (!auth.accountExists || auth.role !== expectedRole) {
    return { action: "redirect-landing" };
  }
  if (!auth.isOnboarded && pathname !== onboardingPath) {
    return { action: "redirect", to: onboardingPath };
  }
  return { action: "allow" };
};

export type GateErrorOutcome = Exclude<ApiErrorOutcome, { kind: "signed-out" }>;

export type GateDecisionWithErrors =
  GateDecision | { action: "error"; outcome: GateErrorOutcome };

export interface GateWithErrorsInput extends GateInput {
  error: unknown;
}

export const decideAccountGateWithErrors = ({
  error,
  ...input
}: GateWithErrorsInput): GateDecisionWithErrors => {
  if (input.status === "error") {
    const outcome = classifyApiError(error);
    if (outcome.kind === "signed-out") return { action: "redirect-landing" };
    return { action: "error", outcome };
  }
  return decideAccountGate(input);
};

export type SessionGateDecision =
  GateDecisionWithErrors | { action: "signed-out"; requestId: string | null };

export const decideSessionAccountGate = ({
  error,
  ...input
}: GateWithErrorsInput): SessionGateDecision => {
  if (input.status === "error") {
    const outcome = classifyApiError(error);
    if (outcome.kind === "signed-out") {
      return {
        action: "signed-out",
        requestId: isApiError(error) ? (error.requestId ?? null) : null,
      };
    }
    return { action: "error", outcome };
  }
  return decideAccountGate(input);
};
