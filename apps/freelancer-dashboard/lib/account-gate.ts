import {
  decideAccountGate,
  type GateAuthStatus,
  type GateDecision,
} from "@onemarketplace/web-core";
import { classifyApiError, type ApiErrorOutcome } from "./api-errors";

export const ONBOARDING_PATH = "/profile/edit";

export type FreelancerGateDecision =
  | GateDecision
  | {
      action: "error";
      outcome: Exclude<ApiErrorOutcome, { kind: "signed-out" }>;
    };

export interface FreelancerGateInput {
  status: "pending" | "error" | "success";
  auth: GateAuthStatus | null | undefined;
  error: unknown;
  pathname: string;
}

export const decideFreelancerGate = ({
  status,
  auth,
  error,
  pathname,
}: FreelancerGateInput): FreelancerGateDecision => {
  if (status === "error") {
    const outcome = classifyApiError(error);
    if (outcome.kind === "signed-out") return { action: "redirect-landing" };
    return { action: "error", outcome };
  }
  return decideAccountGate({
    status,
    auth,
    pathname,
    expectedRole: "freelancer",
    onboardingPath: ONBOARDING_PATH,
  });
};
