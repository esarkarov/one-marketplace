"use client";

import { useAuth } from "@clerk/nextjs";
import {
  apiErrorView,
  resetWebCore,
  shouldPlayMessageSound,
  useAccount,
  useAccountGate,
  useMessagingSocket,
  useNotificationStream,
} from "@onemarketplace/web-core";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { ApiErrorState } from "./_components/feedback/api-error-state";
import { messageSound } from "./hooks/message-sound";

const ONBOARDING_PATH = "/profile/edit";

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
  const pathname = usePathname();
  const router = useRouter();
  const { decision, retry, retrying } = useAccountGate({
    expectedRole: "freelancer",
    onboardingPath: ONBOARDING_PATH,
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
        onRetry={retry}
        retrying={retrying}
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
