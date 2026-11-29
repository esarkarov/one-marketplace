import type { GateAuthStatus } from "@onemarketplace/web-core";

export const CLIENT_GATE: {
  expectedRole: GateAuthStatus["role"];
  onboardingPath: string;
} = {
  expectedRole: "client",
  onboardingPath: "/profile/edit",
};
