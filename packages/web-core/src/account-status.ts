import {
  createApiClient,
  isApiError,
  unwrap,
  type ApiClient,
} from "@onemarketplace/api-client";
import type { QueryClient } from "@tanstack/react-query";
import type { ApiConfig } from "./provider";

export type FreshTokenGetter = () => Promise<string | null>;

interface GetterRef {
  current: FreshTokenGetter;
}

const freshTokenGetters = new WeakMap<QueryClient, GetterRef[]>();
const forcedFresh = new WeakSet<QueryClient>();
const freshClients = new WeakMap<AbortSignal, Promise<ApiClient>>();

const currentGetter = (
  queryClient: QueryClient,
): FreshTokenGetter | undefined =>
  freshTokenGetters.get(queryClient)?.at(-1)?.current;

export const registerFreshTokenGetter = (
  queryClient: QueryClient,
  getter: GetterRef,
): (() => void) => {
  const stack = freshTokenGetters.get(queryClient) ?? [];
  freshTokenGetters.set(queryClient, [...stack, getter]);
  return () => {
    const rest = (freshTokenGetters.get(queryClient) ?? []).filter(
      (entry) => entry !== getter,
    );
    if (rest.length > 0) freshTokenGetters.set(queryClient, rest);
    else freshTokenGetters.delete(queryClient);
  };
};

export const requestFreshAccountStatus = (queryClient: QueryClient): void => {
  forcedFresh.add(queryClient);
};

const fetchAuthStatus = (client: ApiClient, signal?: AbortSignal) =>
  unwrap(
    client.GET("/api/v1/auth/status", {
      params: { query: {} },
      ...(signal ? { signal } : {}),
    }),
  );

const isUnauthorized = (error: unknown): boolean =>
  isApiError(error) && error.status === 401;

export interface AccountStatusFetch {
  api: ApiClient;
  config: ApiConfig;
  queryClient: QueryClient;
  context: { signal: AbortSignal };
}

export const fetchAccountStatus = async ({
  api,
  config,
  queryClient,
  context,
}: AccountStatusFetch): ReturnType<typeof fetchAuthStatus> => {
  if (!currentGetter(queryClient)) return fetchAuthStatus(api);

  const signal = context.signal;
  const reused = freshClients.get(signal);
  if (reused) return fetchAuthStatus(await reused, signal);

  const freshClient = (): Promise<ApiClient> => {
    const read = currentGetter(queryClient);
    const client = (read ? read() : Promise.resolve(null)).then((token) =>
      createApiClient({
        baseUrl: config.baseUrl,
        getToken: async () => token,
        getRole: () => config.role,
        getScope: () => config.scope,
      }),
    );
    freshClients.set(signal, client);
    return client;
  };

  if (forcedFresh.delete(queryClient)) {
    return fetchAuthStatus(await freshClient(), signal);
  }

  try {
    return await fetchAuthStatus(api, signal);
  } catch (error) {
    if (!isUnauthorized(error) || !currentGetter(queryClient)) throw error;
    return fetchAuthStatus(await freshClient(), signal);
  }
};
