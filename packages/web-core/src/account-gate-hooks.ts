import { unwrap } from "@onemarketplace/api-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import {
  decideAccountGateWithErrors,
  decideSessionAccountGate,
  type GateAuthStatus,
  type GateDecisionWithErrors,
  type SessionGateDecision,
} from "./account-gate";
import {
  fetchAccountStatus,
  registerFreshTokenGetter,
  requestFreshAccountStatus,
  type FreshTokenGetter,
} from "./account-status";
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

export interface SessionAccountGateOptions extends AccountGateOptions {
  getFreshToken: FreshTokenGetter;
}

export interface SessionAccountGateState {
  decision: SessionGateDecision;
  retry: () => void;
  retrying: boolean;
}

export const useSessionAccountGate = ({
  getFreshToken,
  expectedRole,
  onboardingPath,
  pathname,
}: SessionAccountGateOptions): SessionAccountGateState => {
  const api = useApi();
  const config = useApiConfig();
  const queryClient = useQueryClient();
  const getter = useRef(getFreshToken);

  useLayoutEffect(() => {
    getter.current = getFreshToken;
  });

  useLayoutEffect(
    () => registerFreshTokenGetter(queryClient, getter),
    [queryClient],
  );

  const query = useQuery({
    queryKey: queryKeys.auth(config.role, config.scope),
    queryFn: (context) =>
      fetchAccountStatus({ api, config, queryClient, context }),
  });

  const decision = decideSessionAccountGate({
    status: query.status,
    auth: query.data,
    error: query.error,
    pathname,
    expectedRole,
    onboardingPath,
  });

  return {
    decision,
    retry: () => {
      if (decision.action === "signed-out" && !query.isFetching) {
        requestFreshAccountStatus(queryClient);
      }
      void query.refetch();
    },
    retrying: query.isFetching,
  };
};
