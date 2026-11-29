import type { NotificationCategory } from "../app/_components/notifications/types";

export interface NotificationRoute {
  category: NotificationCategory;
  base: string | null;
}

export const NOTIFICATIONS_PAGE = "/notifications";

const CONTRACTS = { category: "Contracts", base: "/contracts" } as const;
const NO_ROUTE_ACCOUNT = { category: "Account", base: null } as const;

export const NOTIFICATION_ROUTES: Readonly<Record<string, NotificationRoute>> =
  {
    CONTRACT_OFFER: CONTRACTS,
    CONTRACT_ACCEPTED: CONTRACTS,
    CONTRACT_DECLINED: CONTRACTS,
    CONTRACT_WITHDRAWN: CONTRACTS,
    CONTRACT_COMPLETED: CONTRACTS,
    MILESTONE_ADDED: CONTRACTS,
    MILESTONE_SUBMITTED: CONTRACTS,
    MILESTONE_APPROVED: CONTRACTS,
    MILESTONE_CHANGES_REQUESTED: CONTRACTS,
    MILESTONE_FUNDED: { category: "Payments", base: "/contracts" },
    PAYOUT_COMPLETED: { category: "Payments", base: "/settings" },
    PROPOSAL_VIEWED: { category: "Proposals", base: "/my-proposals" },
    PROPOSAL_INTERVIEWED: { category: "Proposals", base: "/messages" },
    AGENCY_INVITATION: { category: "Account", base: "/agency-invitations" },
    AGENCY_WELCOME_BONUS: NO_ROUTE_ACCOUNT,
    REVIEW_RECEIVED: NO_ROUTE_ACCOUNT,
  };

export const notificationCategory = (type: string): NotificationCategory =>
  NOTIFICATION_ROUTES[type]?.category ?? "Account";

const internalTarget = (
  link: string | null | undefined,
): { pathname: string; search: string } | null => {
  if (!link || !link.startsWith("/") || link.startsWith("//")) return null;
  try {
    const url = new URL(link, "http://freelancer.invalid");
    if (url.origin !== "http://freelancer.invalid") return null;
    return { pathname: url.pathname, search: url.search };
  } catch {
    return null;
  }
};

export const notificationHref = (
  type: string,
  link?: string | null,
): string => {
  const base = NOTIFICATION_ROUTES[type]?.base ?? null;
  if (!base) return NOTIFICATIONS_PAGE;
  const target = internalTarget(link);
  if (
    target &&
    (target.pathname === base || target.pathname.startsWith(`${base}/`))
  ) {
    return `${target.pathname}${target.search}`;
  }
  return base;
};
