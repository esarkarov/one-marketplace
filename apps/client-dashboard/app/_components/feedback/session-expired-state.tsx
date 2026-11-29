"use client";

import type { ApiErrorView } from "@onemarketplace/web-core";
import { useState } from "react";

export function SessionExpiredState({
  view,
  onRetry,
  onSignOut,
  retrying = false,
}: {
  view: ApiErrorView;
  onRetry: () => void;
  onSignOut: () => Promise<unknown>;
  retrying?: boolean;
}) {
  const [signingOut, setSigningOut] = useState(false);

  const signOut = () => {
    setSigningOut(true);
    onSignOut().catch(() => setSigningOut(false));
  };

  return (
    <div
      role="alert"
      className="flex min-h-svh items-center justify-center bg-[#f4f6f2] px-5 font-(family-name:--font-dm-sans) text-[#242724]"
    >
      <section className="w-full max-w-md rounded-2xl border border-black/8 bg-white p-6 text-center">
        <h1 className="text-lg font-semibold">{view.title}</h1>
        <p className="mt-2 text-sm text-[#72776f]">{view.message}</p>
        {view.reference && (
          <p className="mt-2 text-xs text-[#93978f]">
            Reference {view.reference}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={signOut}
            disabled={signingOut}
            className="inline-flex h-11 cursor-pointer items-center justify-center rounded-xl border border-black/10 bg-white px-5 text-sm font-semibold text-[#242724] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying || signingOut}
            className="inline-flex h-11 cursor-pointer items-center justify-center rounded-xl bg-[#252724] px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {retrying ? "Retrying…" : "Try again"}
          </button>
        </div>
      </section>
    </div>
  );
}
