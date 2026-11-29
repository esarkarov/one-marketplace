import {
  apiErrorView,
  sessionExpiredView,
  type ApiErrorView,
  type SessionGateDecision,
} from "@onemarketplace/web-core";

export type GateScreen =
  | { kind: "children" }
  | { kind: "loading" }
  | { kind: "landing" }
  | { kind: "redirect"; to: string }
  | { kind: "error"; view: ApiErrorView }
  | { kind: "expired"; view: ApiErrorView };

export const gateScreen = (decision: SessionGateDecision): GateScreen => {
  switch (decision.action) {
    case "allow":
      return { kind: "children" };
    case "wait":
      return { kind: "loading" };
    case "redirect-landing":
      return { kind: "landing" };
    case "redirect":
      return { kind: "redirect", to: decision.to };
    case "error":
      return { kind: "error", view: apiErrorView(decision.outcome) };
    case "signed-out":
      return { kind: "expired", view: sessionExpiredView(decision.requestId) };
  }
};
