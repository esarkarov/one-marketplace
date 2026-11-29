"use client";

import { isApiError, unwrap } from "@onemarketplace/api-client";
import {
  classifyApiError,
  useApi,
  useApiConfig,
} from "@onemarketplace/web-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  PROFILE_NOT_FOUND_CODE,
  type FreelancerProfile,
  type FreelancerProfileBody,
} from "@/lib/freelancer-profile";
import {
  applySavedProfile,
  FREELANCER_PROFILE_QUERY_KEY,
  recheckSession,
} from "@/lib/profile-cache";

export const useFreelancerProfile = (enabled = true) => {
  const api = useApi();
  return useQuery<FreelancerProfile | null>({
    queryKey: FREELANCER_PROFILE_QUERY_KEY,
    enabled,
    queryFn: async () => {
      try {
        return await unwrap(
          api.GET("/api/v1/freelancer/profile", { params: { query: {} } }),
        );
      } catch (error) {
        if (isApiError(error) && error.code === PROFILE_NOT_FOUND_CODE) {
          return null;
        }
        throw error;
      }
    },
  });
};

export const useSaveFreelancerProfile = () => {
  const api = useApi();
  const { role, scope } = useApiConfig();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: FreelancerProfileBody) =>
      unwrap(
        api.PUT("/api/v1/freelancer/profile", { params: { query: {} }, body }),
      ),
    onSuccess: (saved) =>
      applySavedProfile(queryClient, { role, scope }, saved),
  });
};

export const useRecheckSessionOnSignedOut = (error: unknown) => {
  const { role, scope } = useApiConfig();
  const queryClient = useQueryClient();
  const signedOut =
    error !== null &&
    error !== undefined &&
    classifyApiError(error).kind === "signed-out";

  useEffect(() => {
    if (signedOut) void recheckSession(queryClient, { role, scope });
  }, [signedOut, queryClient, role, scope]);
};
