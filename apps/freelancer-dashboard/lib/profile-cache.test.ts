import { queryKeys } from "@onemarketplace/web-core";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type {
  FreelancerProfile,
  FreelancerProfileSaved,
} from "./freelancer-profile";
import {
  applySavedProfile,
  CONNECTS_QUERY_KEY,
  FREELANCER_PROFILE_QUERY_KEY,
  recheckSession,
} from "./profile-cache";

const AUDIENCE = { role: "freelancer" as const, scope: undefined };
const AUTH_KEY = queryKeys.auth("freelancer", undefined);

const saved: FreelancerProfileSaved = {
  availabilityStatus: "AVAILABLE",
  city: "Berlin",
  country: "DE",
  experienceLevel: "Expert",
  hourlyRateCents: 4500,
  identityVerified: false,
  joinedAt: null,
  languages: [{ language: "German", proficiency: "Native" }],
  portfolios: [],
  professionalDescription: "Builds things",
  professionalTitle: "Engineer",
  skills: ["a", "b", "c"],
  weeklyAvailability: "30+ hours / week",
};

const existing = {
  ...saved,
  agency: null,
  city: "Paris",
  createdAt: null,
  hourlyRateCents: 2000,
  id: "6b7c6a3e-0b3c-4e7a-9a54-1f6d1d3c7a10",
  joinedAt: "2026-01-02T00:00:00.000Z",
  stats: {
    completedJobs: 2,
    jobSuccessScore: 90,
    ongoingJobs: 1,
    rating: 4.5,
    reviewCount: 2,
    totalEarningCents: 100_000,
  },
  updatedAt: null,
  workHistory: [],
} satisfies FreelancerProfile;

const seeded = () => {
  const client = new QueryClient();
  client.setQueryData(AUTH_KEY, {
    role: "freelancer",
    accountExists: true,
    accountId: "acc",
    isOnboarded: false,
  });
  client.setQueryData(CONNECTS_QUERY_KEY, { balance: 0 });
  return client;
};

const invalidated = (client: QueryClient, key: readonly unknown[]) =>
  client.getQueryState(key)?.isInvalidated ?? false;

describe("applySavedProfile", () => {
  it("invalidates the account status query after a save", async () => {
    const client = seeded();
    await applySavedProfile(client, AUDIENCE, saved);
    expect(invalidated(client, AUTH_KEY)).toBe(true);
  });

  it("does not touch the account status of another role", async () => {
    const client = seeded();
    const clientKey = queryKeys.auth("client", undefined);
    client.setQueryData(clientKey, { isOnboarded: true });
    await applySavedProfile(client, AUDIENCE, saved);
    expect(invalidated(client, clientKey)).toBe(false);
  });

  it("invalidates the profile and connects queries", async () => {
    const client = seeded();
    client.setQueryData(FREELANCER_PROFILE_QUERY_KEY, null);
    await applySavedProfile(client, AUDIENCE, saved);
    expect(invalidated(client, FREELANCER_PROFILE_QUERY_KEY)).toBe(true);
    expect(invalidated(client, CONNECTS_QUERY_KEY)).toBe(true);
  });

  it("merges the saved fields into a cached profile and keeps the rest", async () => {
    const client = seeded();
    client.setQueryData(FREELANCER_PROFILE_QUERY_KEY, existing);
    await applySavedProfile(client, AUDIENCE, saved);
    const cached = client.getQueryData<FreelancerProfile>(
      FREELANCER_PROFILE_QUERY_KEY,
    );
    expect(cached?.city).toBe("Berlin");
    expect(cached?.hourlyRateCents).toBe(4500);
    expect(cached?.stats.completedJobs).toBe(2);
    expect(cached?.id).toBe(existing.id);
    expect(cached?.joinedAt).toBe(existing.joinedAt);
  });

  it("leaves a missing profile for the refetch", async () => {
    const client = seeded();
    client.setQueryData(FREELANCER_PROFILE_QUERY_KEY, null);
    await applySavedProfile(client, AUDIENCE, saved);
    expect(client.getQueryData(FREELANCER_PROFILE_QUERY_KEY)).toBeNull();
  });
});

describe("recheckSession", () => {
  it("invalidates the account status query", async () => {
    const client = seeded();
    await recheckSession(client, AUDIENCE);
    expect(invalidated(client, AUTH_KEY)).toBe(true);
  });
});
