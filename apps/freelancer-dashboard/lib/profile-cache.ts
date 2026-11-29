import type { Role, Scope } from "@onemarketplace/api-client";
import { queryKeys } from "@onemarketplace/web-core";
import type { QueryClient } from "@tanstack/react-query";
import {
  mergeSavedProfile,
  type FreelancerProfile,
  type FreelancerProfileSaved,
} from "./freelancer-profile";

export const FREELANCER_PROFILE_QUERY_KEY = ["profile-metadata"] as const;
export const CONNECTS_QUERY_KEY = ["connects"] as const;

export const applySavedProfile = async (
  queryClient: QueryClient,
  audience: { role: Role; scope?: Scope | undefined },
  saved: FreelancerProfileSaved,
): Promise<void> => {
  const current = queryClient.getQueryData<FreelancerProfile | null>(
    FREELANCER_PROFILE_QUERY_KEY,
  );
  const merged = mergeSavedProfile(current, saved);
  if (merged) {
    queryClient.setQueryData<FreelancerProfile | null>(
      FREELANCER_PROFILE_QUERY_KEY,
      merged,
    );
  }
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeys.auth(audience.role, audience.scope),
    }),
    queryClient.invalidateQueries({ queryKey: FREELANCER_PROFILE_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: CONNECTS_QUERY_KEY }),
  ]);
};

export const recheckSession = (
  queryClient: QueryClient,
  audience: { role: Role; scope?: Scope | undefined },
): Promise<void> =>
  queryClient.invalidateQueries({
    queryKey: queryKeys.auth(audience.role, audience.scope),
  });
