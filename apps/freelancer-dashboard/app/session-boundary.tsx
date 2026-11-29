"use client";

import { useAuth } from "@clerk/nextjs";
import {
  resetWebCore,
  shouldPlayMessageSound,
  useAccount,
  useMessagingSocket,
  useNotificationStream,
  useSessionAccountGate,
} from "@onemarketplace/web-core";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { gateScreen } from "@/lib/gate-screen";
import { ApiErrorState } from "./_components/feedback/api-error-state";
import { SessionExpiredState } from "./_components/feedback/session-expired-state";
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
  const { getToken, signOut } = useAuth();
  const { decision, retry, retrying } = useSessionAccountGate({
    expectedRole: "freelancer",
    onboardingPath: ONBOARDING_PATH,
    pathname,
    getFreshToken: () => getToken({ skipCache: true }),
  });

  const screen = gateScreen(decision);
  const redirectTo = screen.kind === "redirect" ? screen.to : null;
  const toLanding = screen.kind === "landing";

  useEffect(() => {
    if (toLanding) window.location.assign(LANDING_PAGE);
    else if (redirectTo) router.replace(redirectTo);
  }, [toLanding, redirectTo, router]);

  if (screen.kind === "expired") {
    return (
      <SessionExpiredState
        view={screen.view}
        onRetry={retry}
        onSignOut={() => signOut({ redirectUrl: LANDING_PAGE })}
        retrying={retrying}
      />
    );
  }

  if (screen.kind === "error") {
    return (
      <ApiErrorState view={screen.view} onRetry={retry} retrying={retrying} />
    );
  }

  if (screen.kind !== "children") {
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
