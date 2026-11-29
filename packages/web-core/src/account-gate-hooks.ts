import {
  createApiClient,
  isApiError,
  unwrap,
  type ApiClient,
} from "@onemarketplace/api-client";
import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import {
  decideAccountGateWithErrors,
  decideSessionAccountGate,
  type GateAuthStatus,
  type GateDecisionWithErrors,
  type SessionGateDecision,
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

export interface SessionAccountGateOptions extends AccountGateOptions {
  getFreshToken: () => Promise<string | null>;
}

export interface SessionAccountGateState {
  decision: SessionGateDecision;
  retry: () => void;
  retrying: boolean;
}

const FRESH_TOKEN_RETRIES = 1;

const fetchAuthStatus = (client: ApiClient, signal: AbortSignal) =>
  unwrap(client.GET("/api/v1/auth/status", { params: { query: {} }, signal }));

const isUnauthorized = (error: unknown): boolean =>
  isApiError(error) && error.status === 401;

export const useSessionAccountGate = ({
  getFreshToken,
  expectedRole,
  onboardingPath,
  pathname,
}: SessionAccountGateOptions): SessionAccountGateState => {
  const api = useApi();
  const { role, scope, baseUrl } = useApiConfig();
  const latestGetFreshToken = useRef(getFreshToken);
  const freshOnNextFetch = useRef(false);

  useLayoutEffect(() => {
    latestGetFreshToken.current = getFreshToken;
  });

  const query = useQuery({
    queryKey: queryKeys.auth(role, scope),
    queryFn: async ({ signal }) => {
      const freshClient = async (): Promise<ApiClient> => {
        const token = await latestGetFreshToken.current();
        return createApiClient({
          baseUrl,
          getToken: async () => token,
          getRole: () => role,
          getScope: () => scope,
        });
      };

      const attempt = async (
        client: ApiClient,
        freshRetriesLeft: number,
      ): ReturnType<typeof fetchAuthStatus> => {
        try {
          return await fetchAuthStatus(client, signal);
        } catch (error) {
          if (!isUnauthorized(error) || freshRetriesLeft <= 0) throw error;
          return attempt(await freshClient(), freshRetriesLeft - 1);
        }
      };

      if (freshOnNextFetch.current) {
        freshOnNextFetch.current = false;
        return attempt(await freshClient(), 0);
      }
      return attempt(api, FRESH_TOKEN_RETRIES);
    },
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
      if (decision.action === "signed-out") freshOnNextFetch.current = true;
      void query.refetch();
    },
    retrying: query.isFetching,
  };
};
