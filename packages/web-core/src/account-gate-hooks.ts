import { unwrap } from "@onemarketplace/api-client";
import { useQuery } from "@tanstack/react-query";
import {
  decideAccountGateWithErrors,
  type GateAuthStatus,
  type GateDecisionWithErrors,
} from "./account-gate";
import { useApi, useApiConfig } from "./provider";
import { queryKeys } from "./query-keys";

export interface AccountGateOptions {
  expectedRole: GateAuthStatus["role"];
  onboardingPath: string;
  pathname: string;
}

export interface AccountGateState {
  decision: GateDecisionWithErrors;
  retry: () => void;
  retrying: boolean;
}

export const useAccountGate = ({
  expectedRole,
  onboardingPath,
  pathname,
}: AccountGateOptions): AccountGateState => {
  const api = useApi();
  const { role, scope } = useApiConfig();

  const query = useQuery({
    queryKey: queryKeys.auth(role, scope),
    queryFn: () =>
      unwrap(api.GET("/api/v1/auth/status", { params: { query: {} } })),
  });

  return {
    decision: decideAccountGateWithErrors({
      status: query.status,
      auth: query.data,
      error: query.error,
      pathname,
      expectedRole,
      onboardingPath,
    }),
    retry: () => void query.refetch(),
    retrying: query.isFetching,
  };
};
