import { ApiError } from "@onemarketplace/api-client";
import { describe, expect, it } from "vitest";
import {
  addSkill,
  emptyProfileValues,
  fieldErrorsFromApi,
  HOURLY_RATE_MESSAGE,
  LANGUAGES_MESSAGE,
  mergeSavedProfile,
  PORTFOLIOS_MAX_MESSAGE,
  PORTFOLIOS_MIN_MESSAGE,
  profileScreen,
  profileStrength,
  profileToValues,
  saveErrorFeedback,
  SKILLS_MESSAGE,
  strengthInputFromProfile,
  toProfileBody,
  validateHourlyRate,
  validatePortfolioDraft,
  validateProfileValues,
  validateSkill,
  type FreelancerProfile,
  type FreelancerProfileSaved,
  type FreelancerProfileValues,
  type PortfolioValue,
} from "./freelancer-profile";

const STORED_COVER = "https://ik.imagekit.io/demo/cover.png";

const portfolioValue = (overrides: Partial<PortfolioValue> = {}) => ({
  key: "p1",
  title: "Fintech app",
  category: "Web application",
  description: "Rebuilt the onboarding flow and cut drop-off by a third.",
  liveUrl: "",
  coverUrl: STORED_COVER,
  ...overrides,
});

const valid = (): FreelancerProfileValues => ({
  firstName: "Ada",
  lastName: "Lovelace",
  country: "GB",
  city: "London",
  professionalTitle: "Software Engineer",
  professionalDescription:
    "I design and build reliable web platforms, from the data model to the last pixel of the UI.",
  hourlyRate: 45.5,
  availabilityStatus: "AVAILABLE",
  weeklyAvailability: "30+ hours / week",
  experienceLevel: "Expert",
  languages: [{ language: "English", proficiency: "Native" }],
  skills: ["TypeScript", "React", "Postgres"],
  portfolios: [portfolioValue()],
});

const profile: FreelancerProfile = {
  agency: null,
  availabilityStatus: "LIMITED",
  city: "Lisbon",
  country: "PT",
  createdAt: null,
  experienceLevel: "Intermediate",
  hourlyRateCents: 3250,
  id: "6b7c6a3e-0b3c-4e7a-9a54-1f6d1d3c7a10",
  identityVerified: true,
  joinedAt: "2026-02-01T00:00:00.000Z",
  languages: [{ language: "Portuguese", proficiency: "Native" }],
  portfolios: [
    {
      category: "Mobile",
      coverImage: { imageId: "img", url: STORED_COVER },
      createdAt: null,
      description: "A banking app",
      freelancerId: "f1",
      id: "port-1",
      liveUrl: null,
      title: "Bank",
      updatedAt: null,
    },
  ],
  professionalDescription: "Mobile developer",
  professionalTitle: "iOS Engineer",
  skills: ["Swift", "UIKit", "Combine"],
  stats: {
    completedJobs: 1,
    jobSuccessScore: 100,
    ongoingJobs: 0,
    rating: 5,
    reviewCount: 1,
    totalEarningCents: 50_000,
  },
  updatedAt: null,
  weeklyAvailability: "Less than 20 hours / week",
  workHistory: [],
};

const account = { firstName: "Ana", lastName: "Silva", fallbackCountry: "ES" };

describe("profileToValues", () => {
  it("uses defaults and the account for a new freelancer", () => {
    const values = profileToValues(null, account);
    expect(values).toEqual({
      ...emptyProfileValues(),
      firstName: "Ana",
      lastName: "Silva",
      country: "ES",
    });
  });

  it("maps a stored profile, converting cents to dollars", () => {
    const values = profileToValues(profile, account);
    expect(values.hourlyRate).toBe(32.5);
    expect(values.country).toBe("PT");
    expect(values.professionalTitle).toBe("iOS Engineer");
    expect(values.portfolios).toEqual([
      {
        key: "port-1",
        title: "Bank",
        category: "Mobile",
        description: "A banking app",
        liveUrl: "",
        coverUrl: STORED_COVER,
      },
    ]);
  });

  it("falls back to the account country when the profile has none", () => {
    expect(profileToValues({ ...profile, country: "" }, account).country).toBe(
      "ES",
    );
  });
});

describe("toProfileBody", () => {
  it("maps the form to the API request with cents and trimmed text", () => {
    const body = toProfileBody({
      ...valid(),
      city: "  London ",
      country: "gb",
      skills: [" TypeScript ", "React", "Postgres"],
      portfolios: [
        portfolioValue({ liveUrl: " https://example.com " }),
        portfolioValue({ key: "p2", coverUrl: "data:image/png;base64,AAAA" }),
      ],
    });
    expect(body).toEqual({
      freelancerMetadata: {
        professionalTitle: "Software Engineer",
        professionalDescription: valid().professionalDescription,
        hourlyRateCents: 4550,
        country: "GB",
        city: "London",
        availabilityStatus: "AVAILABLE",
        weeklyAvailability: "30+ hours / week",
        experienceLevel: "Expert",
        languages: [{ language: "English", proficiency: "Native" }],
        skills: ["TypeScript", "React", "Postgres"],
      },
      freelancerPortfolios: [
        {
          title: "Fintech app",
          category: "Web application",
          description: portfolioValue().description,
          liveUrl: "https://example.com",
          coverImage: { url: STORED_COVER },
        },
        {
          title: "Fintech app",
          category: "Web application",
          description: portfolioValue().description,
          liveUrl: null,
          coverImage: { url: "data:image/png;base64,AAAA" },
        },
      ],
    });
  });

  it("never sends names, snake_case keys or dollars", () => {
    const body = toProfileBody(valid());
    const json = JSON.stringify(body);
    expect(json).not.toMatch(/firstName|lastName|hourly_rate|_url|client_id/);
    expect(body.freelancerMetadata).not.toHaveProperty("hourlyRate");
  });
});

describe("validateProfileValues", () => {
  it("accepts a complete profile", () => {
    expect(validateProfileValues(valid(), new Set(["GB"]))).toEqual({});
  });

  it("requires every text field", () => {
    const errors = validateProfileValues({
      ...valid(),
      firstName: " ",
      lastName: "",
      country: "",
      city: "",
      professionalTitle: "",
      professionalDescription: "",
      availabilityStatus: "",
      weeklyAvailability: "",
      experienceLevel: "",
    });
    expect(Object.keys(errors).sort()).toEqual([
      "availabilityStatus",
      "city",
      "country",
      "experienceLevel",
      "firstName",
      "lastName",
      "professionalDescription",
      "professionalTitle",
      "weeklyAvailability",
    ]);
  });

  it("enforces the API length limits", () => {
    const errors = validateProfileValues({
      ...valid(),
      city: "x".repeat(101),
      professionalTitle: "x".repeat(101),
      professionalDescription: "x".repeat(5001),
      experienceLevel: "x".repeat(51),
    });
    expect(errors.city).toMatch(/at most 100/);
    expect(errors.professionalTitle).toMatch(/at most 100/);
    expect(errors.professionalDescription).toMatch(/at most 5000/);
    expect(errors.experienceLevel).toMatch(/at most 50/);
  });

  it("keeps the 80 character minimum for the description", () => {
    expect(
      validateProfileValues({ ...valid(), professionalDescription: "short" })
        .professionalDescription,
    ).toMatch(/at least 80/);
  });

  it("requires a known ISO country code", () => {
    expect(
      validateProfileValues({ ...valid(), country: "England" }).country,
    ).toBe("Select your country.");
    expect(
      validateProfileValues({ ...valid(), country: "ZZ" }, new Set(["GB"]))
        .country,
    ).toBe("Select your country.");
  });

  it("bounds the hourly rate to 500 to 100000 cents", () => {
    expect(
      validateProfileValues({ ...valid(), hourlyRate: 4.99 }).hourlyRate,
    ).toBe(HOURLY_RATE_MESSAGE);
    expect(
      validateProfileValues({ ...valid(), hourlyRate: 1000.01 }).hourlyRate,
    ).toBe(HOURLY_RATE_MESSAGE);
    expect(
      validateProfileValues({ ...valid(), hourlyRate: 5 }).hourlyRate,
    ).toBeUndefined();
    expect(
      validateProfileValues({ ...valid(), hourlyRate: 1000 }).hourlyRate,
    ).toBeUndefined();
    expect(
      validateProfileValues({ ...valid(), hourlyRate: Number.NaN }).hourlyRate,
    ).toBe("Hourly rate is required.");
  });

  it("requires 3 to 15 skills of at most 20 characters", () => {
    expect(
      validateProfileValues({ ...valid(), skills: ["a", "b"] }).skills,
    ).toBe(SKILLS_MESSAGE);
    expect(
      validateProfileValues({
        ...valid(),
        skills: Array.from({ length: 16 }, (_, index) => `s${index}`),
      }).skills,
    ).toBe(SKILLS_MESSAGE);
    expect(
      validateProfileValues({ ...valid(), skills: ["a", "b", "x".repeat(21)] })
        .skills,
    ).toBe(SKILLS_MESSAGE);
  });

  it("requires 1 to 5 complete languages", () => {
    expect(validateProfileValues({ ...valid(), languages: [] }).languages).toBe(
      LANGUAGES_MESSAGE,
    );
    expect(
      validateProfileValues({
        ...valid(),
        languages: Array.from({ length: 6 }, (_, index) => ({
          language: `L${index}`,
          proficiency: "Fluent",
        })),
      }).languages,
    ).toBe(LANGUAGES_MESSAGE);
    expect(
      validateProfileValues({
        ...valid(),
        languages: [{ language: "", proficiency: "Fluent" }],
      }).languages,
    ).toBe("Select every language.");
  });

  it("requires 1 to 10 portfolio projects with a cover", () => {
    expect(
      validateProfileValues({ ...valid(), portfolios: [] }).portfolios,
    ).toBe(PORTFOLIOS_MIN_MESSAGE);
    expect(
      validateProfileValues({
        ...valid(),
        portfolios: Array.from({ length: 11 }, (_, index) =>
          portfolioValue({ key: `p${index}` }),
        ),
      }).portfolios,
    ).toBe(PORTFOLIOS_MAX_MESSAGE);
    expect(
      validateProfileValues({
        ...valid(),
        portfolios: [portfolioValue({ coverUrl: "" })],
      }).portfolios,
    ).toBe("Project 1: Add a cover image.");
    expect(
      validateProfileValues({
        ...valid(),
        portfolios: [portfolioValue(), portfolioValue({ title: "" })],
      }).portfolios,
    ).toBe("Project 2: Project title is required.");
  });

  it("rejects new covers that exceed the save budget", () => {
    const big = `data:image/png;base64,${"A".repeat(20 * 1024 * 1024)}`;
    expect(
      validateProfileValues({
        ...valid(),
        portfolios: [portfolioValue({ coverUrl: big })],
      }).portfolios,
    ).toMatch(/too large/);
  });
});

describe("validatePortfolioDraft", () => {
  const draft = {
    title: "Fintech app",
    category: "Web",
    description: portfolioValue().description,
    liveUrl: "",
  };

  it("accepts http and https live links and an empty one", () => {
    expect(validatePortfolioDraft(draft)).toEqual({});
    expect(
      validatePortfolioDraft({ ...draft, liveUrl: "http://example.com" }),
    ).toEqual({});
  });

  it("rejects other schemes and overlong values", () => {
    expect(
      validatePortfolioDraft({ ...draft, liveUrl: "javascript:alert(1)" })
        .liveUrl,
    ).toBeDefined();
    expect(
      validatePortfolioDraft({
        ...draft,
        liveUrl: `https://example.com/${"x".repeat(2048)}`,
      }).liveUrl,
    ).toBe("Live link is too long.");
    expect(
      validatePortfolioDraft({ ...draft, title: "x".repeat(101) }).title,
    ).toMatch(/at most 100/);
    expect(
      validatePortfolioDraft({ ...draft, description: "x".repeat(2001) })
        .description,
    ).toMatch(/at most 2000/);
    expect(
      validatePortfolioDraft({ ...draft, description: "too short" })
        .description,
    ).toMatch(/at least 40/);
  });
});

describe("skills", () => {
  it("adds trimmed, unique skills and rejects long ones", () => {
    expect(addSkill(["React"], "  Node ")).toEqual(["React", "Node"]);
    expect(addSkill(["React"], "react")).toEqual(["React"]);
    expect(addSkill(["React"], "x".repeat(21))).toEqual(["React"]);
    expect(validateSkill("x".repeat(21), [])).toMatch(/20 characters/);
    expect(
      validateSkill(
        "new",
        Array.from({ length: 15 }, (_, index) => `s${index}`),
      ),
    ).toMatch(/at most 15/);
  });

  it("validates the hourly rate on its own", () => {
    expect(validateHourlyRate(20)).toBeNull();
    expect(validateHourlyRate(20.123)).toBe(
      "Use a plain amount with at most 2 decimals.",
    );
  });
});

describe("fieldErrorsFromApi", () => {
  it("maps zod paths to form fields and keeps the portfolio index", () => {
    expect(
      fieldErrorsFromApi([
        {
          path: "body.freelancerMetadata.professionalTitle",
          message: "Professional title must be at most 100 characters.",
        },
        {
          path: "body.freelancerMetadata.hourlyRateCents",
          message: "Hourly rate must be between 5 and 1000$.",
        },
        { path: "body.freelancerMetadata.skills.3", message: "Bad skill" },
        {
          path: "body.freelancerMetadata.languages.0.language",
          message: "Bad language",
        },
        {
          path: "body.freelancerPortfolios.1.title",
          message: "Portfolio title must be at most 100 characters.",
        },
        { path: "body.unknown", message: "ignored" },
        { path: "query.role", message: "ignored" },
      ]),
    ).toEqual({
      professionalTitle: "Professional title must be at most 100 characters.",
      hourlyRate: "Hourly rate must be between 5 and 1000$.",
      skills: "Bad skill",
      languages: "Bad language",
      portfolios: "Project 2: Portfolio title must be at most 100 characters.",
    });
  });

  it("keeps the first error per field and handles no details", () => {
    expect(
      fieldErrorsFromApi([
        { path: "body.freelancerMetadata.city", message: "first" },
        { path: "body.freelancerMetadata.city", message: "second" },
      ]),
    ).toEqual({ city: "first" });
    expect(fieldErrorsFromApi(undefined)).toEqual({});
  });
});

describe("saveErrorFeedback", () => {
  const apiError = (
    status: number,
    code: string,
    errors?: { path: string; message: string }[],
  ) =>
    new ApiError({
      status,
      code,
      message: "Internal server detail that must not be shown",
      requestId: "req-1",
      ...(errors ? { errors } : {}),
    });

  it("shows field details from a validation error", () => {
    const feedback = saveErrorFeedback(
      apiError(400, "VALIDATION_ERROR", [
        { path: "body.freelancerMetadata.city", message: "City is too long." },
      ]),
    );
    expect(feedback.fieldErrors).toEqual({ city: "City is too long." });
    expect(feedback.message).toBe(
      "Please fix the highlighted fields before saving.",
    );
    expect(feedback.view.reference).toBe("req-1");
    expect(feedback.recheckSession).toBe(false);
  });

  it("shows the error code for a 4xx without details", () => {
    const feedback = saveErrorFeedback(apiError(400, "BAD_REQUEST"));
    expect(feedback.fieldErrors).toEqual({});
    expect(feedback.message).toContain("BAD_REQUEST");
    expect(feedback.message).not.toContain("Internal server detail");
  });

  it("asks for a session recheck on 401", () => {
    const feedback = saveErrorFeedback(apiError(401, "UNAUTHENTICATED"));
    expect(feedback.recheckSession).toBe(true);
    expect(feedback.message).not.toContain("Internal server detail");
  });

  it("keeps the session and offers a retry on 503", () => {
    const feedback = saveErrorFeedback(apiError(503, "SERVICE_UNAVAILABLE"));
    expect(feedback.recheckSession).toBe(false);
    expect(feedback.view.retryable).toBe(true);
    expect(feedback.message).toMatch(/still signed in/);
  });

  it("shows a generic message for other 5xx and unknown errors", () => {
    const server = saveErrorFeedback(
      apiError(502, "INTERNAL_ERROR", [
        { path: "body.freelancerMetadata.city", message: "leak" },
      ]),
    );
    expect(server.fieldErrors).toEqual({});
    expect(server.message).toBe("Something went wrong. Please try again.");
    expect(saveErrorFeedback(new Error("boom")).message).toBe(
      "Something went wrong. Please try again.",
    );
  });
});

describe("mergeSavedProfile", () => {
  const saved: FreelancerProfileSaved = {
    availabilityStatus: "AVAILABLE",
    city: "Porto",
    country: "PT",
    experienceLevel: "Expert",
    hourlyRateCents: 5000,
    identityVerified: true,
    joinedAt: null,
    languages: [],
    portfolios: [],
    professionalDescription: "New",
    professionalTitle: "Lead",
    skills: ["a", "b", "c"],
    weeklyAvailability: "30+ hours / week",
  };

  it("returns null without a cached profile", () => {
    expect(mergeSavedProfile(null, saved)).toBeNull();
    expect(mergeSavedProfile(undefined, saved)).toBeNull();
  });

  it("overwrites saved fields and keeps stats, work history and joinedAt", () => {
    const merged = mergeSavedProfile(profile, saved);
    expect(merged?.city).toBe("Porto");
    expect(merged?.hourlyRateCents).toBe(5000);
    expect(merged?.stats).toBe(profile.stats);
    expect(merged?.joinedAt).toBe(profile.joinedAt);
    expect(merged?.id).toBe(profile.id);
  });
});

describe("profileScreen", () => {
  const base = {
    editing: false,
    userLoaded: true,
    status: "success" as const,
    profile,
  };

  it("waits for the user and the profile", () => {
    expect(profileScreen({ ...base, userLoaded: false })).toBe("loading");
    expect(profileScreen({ ...base, status: "pending" })).toBe("loading");
  });

  it("shows the error state when the profile cannot be loaded", () => {
    expect(profileScreen({ ...base, status: "error" })).toBe("error");
  });

  it("sends a freelancer without a profile to onboarding from the preview", () => {
    expect(profileScreen({ ...base, profile: null })).toBe(
      "onboarding-redirect",
    );
  });

  it("shows the form for onboarding and for edits", () => {
    expect(profileScreen({ ...base, editing: true, profile: null })).toBe(
      "form",
    );
    expect(profileScreen({ ...base, editing: true })).toBe("form");
  });

  it("shows the preview for an existing profile", () => {
    expect(profileScreen(base)).toBe("preview");
  });
});

describe("profileStrength", () => {
  it("scores an empty account at zero with every suggestion", () => {
    const strength = profileStrength(
      strengthInputFromProfile(null, {
        hasImage: false,
        firstName: null,
        lastName: null,
      }),
    );
    expect(strength.percent).toBe(0);
    expect(strength.suggestions).toHaveLength(6);
  });

  it("reaches 100 for a complete profile", () => {
    const strength = profileStrength({
      hasImage: true,
      firstName: "Ana",
      lastName: "Silva",
      country: "PT",
      city: "Lisbon",
      professionalTitle: "t",
      professionalDescription: "d",
      hourlyRate: 20,
      availabilityStatus: "AVAILABLE",
      weeklyAvailability: "w",
      experienceLevel: "e",
      skillCount: 10,
      languageCount: 3,
      portfolioCount: 3,
    });
    expect(strength).toEqual({ percent: 100, suggestions: [] });
  });

  it("reads camelCase profile fields", () => {
    const strength = profileStrength(
      strengthInputFromProfile(profile, {
        hasImage: true,
        firstName: "Ana",
        lastName: "Silva",
      }),
    );
    expect(strength.suggestions).not.toContain(
      "Complete every professional field.",
    );
    expect(strength.suggestions).not.toContain(
      "Complete your personal details.",
    );
  });
});
