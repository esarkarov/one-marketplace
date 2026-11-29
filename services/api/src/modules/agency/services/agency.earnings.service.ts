import { db } from "@/database/client.js";
import { toSafeCents } from "@/shared/money/money.js";
import { ApiError } from "@/shared/errors/api-error.js";
import { env } from "@/config/env.js";
import { stripe } from "@/infrastructure/payments/stripe.client.js";
import { createConnectAccount } from "@/infrastructure/payments/stripe.idempotency.js";
import { logger } from "@/config/logger.js";
import type { StripeRequirementsLike } from "@/types/common.types.js";
import { EARNINGS_HOLD_PERIOD_MS } from "@/modules/payouts/index.js";
import { STRIPE_PAYOUT_ELIGIBLE_COUNTRIES } from "@/infrastructure/constants/index.js";
import {
  findAgencyPayoutAccount,
  findHasAgencyEarnings,
  listAgencyEarningsWithPayoutState,
  listMonthlyAgencyEarningTotals,
  setAgencyStripeConnectAccountIdIfUnset,
} from "@/modules/agency/repositories/agency.earnings.repository.js";

const MONTHLY_EARNINGS_SPAN = 7;

export const getAgencyMonthlyEarnings = async (agencyId: string) => {
  const earningsCheck = await findHasAgencyEarnings(db, agencyId);
  const hasEarnings = earningsCheck?.hasEarnings ?? false;

  if (!hasEarnings) {
    return {
      hasEarnings: false,
      currentMonthTotalCents: 0,
      previousMonthTotalCents: 0,
      series: [] as Array<{ month: string; totalCents: number }>,
    };
  }

  const spanStart = new Date();
  spanStart.setUTCDate(1);
  spanStart.setUTCHours(0, 0, 0, 0);
  spanStart.setUTCMonth(spanStart.getUTCMonth() - (MONTHLY_EARNINGS_SPAN - 1));

  const rows = await listMonthlyAgencyEarningTotals(db, agencyId, spanStart);

  const totalsByMonth = new Map(
    rows.map((row) => [row.month, toSafeCents(row.totalCents)]),
  );

  const series = Array.from({ length: MONTHLY_EARNINGS_SPAN }, (_, index) => {
    const date = new Date(spanStart);
    date.setUTCMonth(date.getUTCMonth() + index);
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    return { month: key, totalCents: totalsByMonth.get(key) ?? 0 };
  });

  return {
    hasEarnings: true,
    currentMonthTotalCents: series.at(-1)?.totalCents ?? 0,
    previousMonthTotalCents: series.at(-2)?.totalCents ?? 0,
    series,
  };
};

const RECENT_AGENCY_EARNINGS_LIMIT = 20;

export const getAgencyEarningsOverview = async (agencyId: string) => {
  const rows = await listAgencyEarningsWithPayoutState(db, agencyId);

  const now = Date.now();
  let availableCents = 0;
  let pendingCents = 0;
  let withdrawnCents = 0;
  let totalFeesCents = 0;

  const earnings = rows.map((row) => {
    const grossAmountCents = row.amountCents;
    const platformFeeCents = row.platformFeeCents;
    const amountCents = grossAmountCents - platformFeeCents;
    const availableAt = new Date(
      row.createdAt.getTime() + EARNINGS_HOLD_PERIOD_MS,
    );
    const isAvailable = now >= availableAt.getTime();
    totalFeesCents += platformFeeCents;

    // A row already transferred to Stripe (payout_history) is neither
    // available nor pending anymore — the money has already left the
    // platform, so it must not be double-counted as still withdrawable.
    let status: "AVAILABLE" | "PENDING" | "WITHDRAWN";
    if (row.paidOut) {
      withdrawnCents += amountCents;
      status = "WITHDRAWN";
    } else if (isAvailable) {
      availableCents += amountCents;
      status = "AVAILABLE";
    } else {
      pendingCents += amountCents;
      status = "PENDING";
    }

    return {
      id: row.id,
      title: row.contractTitle,
      client: row.clientCompany ?? "Client",
      grossAmountCents,
      platformFeeCents,
      amountCents,
      date: row.createdAt,
      availableAt,
      status,
    };
  });

  return {
    availableCents,
    pendingCents,
    withdrawnCents,
    lifetimeCents: availableCents + pendingCents + withdrawnCents,
    totalFeesCents,
    recentEarnings: earnings.slice(0, RECENT_AGENCY_EARNINGS_LIMIT),
  };
};

const hasBlockingAgencyRequirements = (requirements: StripeRequirementsLike) =>
  (requirements?.entries ?? []).some(
    (entry) =>
      entry.awaiting_action_from === "user" &&
      entry.minimum_deadline.status !== "eventually_due",
  );

const retrieveAgencyConnectRequirements = async (
  connectAccountId: string,
): Promise<StripeRequirementsLike> => {
  const existingAccount = await stripe.v2.core.accounts.retrieve(
    connectAccountId,
    { include: ["requirements"] },
  );
  return existingAccount.requirements;
};

const storeCreatedAgencyConnectAccount = async (
  agencyId: string,
  created: { id: string; requirements?: StripeRequirementsLike },
): Promise<{ id: string; requirements: StripeRequirementsLike }> => {
  if (await setAgencyStripeConnectAccountIdIfUnset(db, agencyId, created.id)) {
    return { id: created.id, requirements: created.requirements };
  }

  const storedId = (await findAgencyPayoutAccount(db, agencyId))
    ?.stripeConnectAccountId;

  if (storedId === created.id) {
    return { id: storedId, requirements: created.requirements };
  }

  await logger.warn({
    message: "A created Stripe Connect account lost the store race.",
    eventName: "connect.account.orphaned",
    attributes: {
      "owner.type": "agency",
      "owner.id": agencyId,
      "stripe.connect_account_id": created.id,
      "stripe.stored_connect_account_id": storedId ?? null,
    },
  });

  if (!storedId) throw new ApiError(404, "Agency workspace not found.");

  return {
    id: storedId,
    requirements: await retrieveAgencyConnectRequirements(storedId),
  };
};

export const getAgencyPayoutManagementUrl = async (agencyId: string) => {
  if (!env.stripeSecretKey || !env.agencyDashboard) {
    throw new ApiError(503, "Payouts are not configured.");
  }

  const agency = await findAgencyPayoutAccount(db, agencyId);

  if (!agency) throw new ApiError(404, "Agency workspace not found.");

  let connectAccountId = agency.stripeConnectAccountId;
  let hasPendingRequirements: boolean;

  if (!connectAccountId) {
    // The agency has no country of its own on file — bootstrap the Connect
    // account with the owner's real country as the best available signal,
    // same fallback-to-"us" rule as freelancer accounts. The payout
    // destination is still the agency's own account, not the owner's.
    const realCountry = agency.ownerCountry?.toUpperCase();
    const connectCountry =
      realCountry && STRIPE_PAYOUT_ELIGIBLE_COUNTRIES.has(realCountry)
        ? realCountry.toLowerCase()
        : "us";

    const connectAccount = await createConnectAccount(["agency", agencyId], {
      contact_email: agency.ownerEmail,
      dashboard: "express",
      identity: { country: connectCountry },
      configuration: {
        recipient: {
          capabilities: {
            stripe_balance: {
              stripe_transfers: { requested: true },
            },
          },
        },
        merchant: {
          capabilities: {
            card_payments: { requested: true },
          },
        },
      },
      defaults: {
        responsibilities: {
          fees_collector: "application_express",
          losses_collector: "application",
        },
      },
      include: ["requirements"],
    });

    const stored = await storeCreatedAgencyConnectAccount(
      agencyId,
      connectAccount,
    );
    connectAccountId = stored.id;
    hasPendingRequirements = hasBlockingAgencyRequirements(stored.requirements);
  } else {
    hasPendingRequirements = hasBlockingAgencyRequirements(
      await retrieveAgencyConnectRequirements(connectAccountId),
    );
  }

  const returnUrl = `${env.agencyDashboard}/finances?section=withdrawals`;

  if (hasPendingRequirements) {
    const accountLink = await stripe.v2.core.accountLinks.create({
      account: connectAccountId,
      use_case: {
        type: "account_onboarding",
        account_onboarding: {
          refresh_url: returnUrl,
          return_url: returnUrl,
        },
      },
    });
    return accountLink.url;
  }

  const loginLink = await stripe.accounts.createLoginLink(connectAccountId);
  return loginLink.url;
};
