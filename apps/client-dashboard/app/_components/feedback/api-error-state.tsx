"use client";

import type { ApiErrorView } from "@onemarketplace/web-core";

export function ApiErrorState({
  view,
  onRetry,
  retrying = false,
}: {
  view: ApiErrorView;
  onRetry?: () => void;
  retrying?: boolean;
}) {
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
        {view.retryable && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="mt-5 inline-flex h-11 cursor-pointer items-center justify-center rounded-xl bg-[#252724] px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {retrying ? "Retrying…" : "Try again"}
          </button>
        )}
      </section>
    </div>
  );
}
