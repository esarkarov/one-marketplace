"use client";

import { useAuth } from "@clerk/nextjs";
import { unwrap } from "@onemarketplace/api-client";
import {
  queryKeys,
  resetWebCore,
  shouldPlayMessageSound,
  useAccount,
  useApi,
  useApiConfig,
  useMessagingSocket,
  useNotificationStream,
} from "@onemarketplace/web-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { decideFreelancerGate } from "@/lib/account-gate";
import { apiErrorView } from "@/lib/api-errors";
import { ApiErrorState } from "./_components/feedback/api-error-state";
import { messageSound } from "./hooks/message-sound";

const LANDING_PAGE =
  process.env.NEXT_PUBLIC_LANDING_PAGE ?? "http://localhost:3000";

export function SessionBoundary({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (isLoaded && !isSignedIn) resetWebCore(queryClient);
  }, [isLoaded, isSignedIn, queryClient]);

  if (!isLoaded || !isSignedIn) return <>{children}</>;

  return (
    <AccountGate>
      <SessionEffects />
      {children}
    </AccountGate>
  );
}

function AccountGate({ children }: { children: React.ReactNode }) {
  const api = useApi();
  const { role, scope } = useApiConfig();
  const pathname = usePathname();
  const router = useRouter();

  const query = useQuery({
    queryKey: queryKeys.auth(role, scope),
    queryFn: () =>
      unwrap(api.GET("/api/v1/auth/status", { params: { query: {} } })),
  });

  const decision = decideFreelancerGate({
    status: query.status,
    auth: query.data,
    error: query.error,
    pathname,
  });

  const redirectTo = decision.action === "redirect" ? decision.to : null;
  const toLanding = decision.action === "redirect-landing";

  useEffect(() => {
    if (toLanding) window.location.assign(LANDING_PAGE);
    else if (redirectTo) router.replace(redirectTo);
  }, [toLanding, redirectTo, router]);

  if (decision.action === "error") {
    return (
      <ApiErrorState
        view={apiErrorView(decision.outcome)}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  if (decision.action !== "allow") {
    return (
      <div
        role="status"
        className="flex min-h-svh items-center justify-center bg-[#f4f6f2] text-sm text-[#72776f]"
      >
        Loading your account…
      </div>
    );
  }

  return <>{children}</>;
}

function SessionEffects() {
  const account = useAccount();
  const pathname = usePathname();
  const onMessagesPage = pathname === "/messages";

  useEffect(() => messageSound.install(), []);
  useNotificationStream();
  useMessagingSocket({
    onConversationUpdate: (payload) => {
      if (!onMessagesPage && shouldPlayMessageSound(payload, account.isMine)) {
        messageSound.play();
      }
    },
  });

  return null;
}
