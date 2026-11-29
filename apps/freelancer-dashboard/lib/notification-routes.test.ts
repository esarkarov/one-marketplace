import { describe, expect, it } from "vitest";
import {
  NOTIFICATIONS_PAGE,
  notificationCategory,
  notificationHref,
} from "./notification-routes";

describe("notificationHref", () => {
  it("keeps an internal link inside the type's route", () => {
    expect(
      notificationHref("MILESTONE_ADDED", "/contracts?contractId=c-1"),
    ).toBe("/contracts?contractId=c-1");
    expect(
      notificationHref("PROPOSAL_INTERVIEWED", "/messages?conversationId=v-1"),
    ).toBe("/messages?conversationId=v-1");
    expect(notificationHref("AGENCY_INVITATION", "/agency-invitations")).toBe(
      "/agency-invitations",
    );
  });

  it("falls back to the route base for a link outside it", () => {
    expect(notificationHref("PROPOSAL_VIEWED", "/contracts")).toBe(
      "/my-proposals",
    );
    expect(notificationHref("CONTRACT_OFFER", null)).toBe("/contracts");
  });

  it("rejects external and protocol-relative links", () => {
    expect(notificationHref("CONTRACT_OFFER", "https://evil.test/x")).toBe(
      "/contracts",
    );
    expect(notificationHref("CONTRACT_OFFER", "//evil.test/contracts")).toBe(
      "/contracts",
    );
  });

  it("sends types without a freelancer route to the notifications page", () => {
    expect(
      notificationHref("AGENCY_WELCOME_BONUS", "/finances?section=connects"),
    ).toBe(NOTIFICATIONS_PAGE);
    expect(notificationHref("UNKNOWN_TYPE", "/contracts")).toBe(
      NOTIFICATIONS_PAGE,
    );
  });
});

describe("notificationCategory", () => {
  it("maps known types and defaults to Account", () => {
    expect(notificationCategory("MILESTONE_FUNDED")).toBe("Payments");
    expect(notificationCategory("PROPOSAL_VIEWED")).toBe("Proposals");
    expect(notificationCategory("CONTRACT_OFFER")).toBe("Contracts");
    expect(notificationCategory("SOMETHING_NEW")).toBe("Account");
  });
});
