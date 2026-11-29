import {
  formatCents,
  isApiError,
  type ApiFieldError,
  type Components,
  type Paths,
} from "@onemarketplace/api-client";
import {
  centsToFormAmount,
  classifyApiError,
  describeApiError,
  toCents,
  type ApiErrorView,
} from "@onemarketplace/web-core";
import {
  isNewCover,
  newCoverBytes,
  NEW_COVERS_MAX_BYTES,
} from "./portfolio-images";

export type FreelancerProfile = Components["schemas"]["FreelancerProfile"];
export type FreelancerProfileSaved =
  Components["schemas"]["FreelancerProfileSaved"];
export type FreelancerPortfolio = Components["schemas"]["FreelancerPortfolio"];
export type FreelancerWorkItem = FreelancerProfile["workHistory"][number];
export type FreelancerProfileBody =
  Paths["/api/v1/freelancer/profile"]["put"]["requestBody"]["content"]["application/json"];

export const PROFILE_NOT_FOUND_CODE = "PROFILE_NOT_FOUND";
export const PROFILE_PATH = "/my-profile";
export const ONBOARDING_PATH = "/profile/edit";

export const PROFILE_LIMITS = {
  professionalTitle: 100,
  professionalDescriptionMin: 80,
  professionalDescription: 5000,
  country: 100,
  city: 100,
  availabilityStatus: 50,
  weeklyAvailability: 50,
  experienceLevel: 50,
  skillsMin: 3,
  skillsMax: 15,
  skillLength: 20,
  languagesMin: 1,
  languagesMax: 5,
  language: 50,
  proficiency: 50,
  portfoliosMin: 1,
  portfoliosMax: 10,
  portfolioTitle: 100,
  portfolioCategory: 100,
  portfolioDescriptionMin: 40,
  portfolioDescription: 2000,
  liveUrl: 2048,
  hourlyRateMinCents: 500,
  hourlyRateMaxCents: 100_000,
} as const;

export const DEFAULT_HOURLY_RATE = 20;
export const DEFAULT_AVAILABILITY_STATUS = "AVAILABLE";
export const DEFAULT_WEEKLY_AVAILABILITY = "20–30 hours / week";
export const DEFAULT_EXPERIENCE_LEVEL = "Entry";

export interface LanguageValue {
  language: string;
  proficiency: string;
}

export interface PortfolioValue {
  key: string;
  title: string;
  category: string;
  description: string;
  liveUrl: string;
  coverUrl: string;
}

export interface ProfileScalarValues {
  firstName: string;
  lastName: string;
  country: string;
  city: string;
  professionalTitle: string;
  professionalDescription: string;
  hourlyRate: number;
  availabilityStatus: string;
  weeklyAvailability: string;
  experienceLevel: string;
}

export interface FreelancerProfileValues extends ProfileScalarValues {
  languages: LanguageValue[];
  skills: string[];
  portfolios: PortfolioValue[];
}

export type ProfileField =
  keyof ProfileScalarValues | "languages" | "skills" | "portfolios";

export type ProfileFieldErrors = Partial<Record<ProfileField, string>>;

export interface PortfolioDraft {
  title: string;
  category: string;
  description: string;
  liveUrl: string;
}

export type PortfolioDraftErrors = Partial<
  Record<keyof PortfolioDraft, string>
>;

const SCALAR_FIELDS: readonly (keyof ProfileScalarValues)[] = [
  "firstName",
  "lastName",
  "country",
  "city",
  "professionalTitle",
  "professionalDescription",
  "hourlyRate",
  "availabilityStatus",
  "weeklyAvailability",
  "experienceLevel",
];

const REQUIRED_TEXT: readonly [keyof ProfileScalarValues, string][] = [
  ["firstName", "First name is required."],
  ["lastName", "Last name is required."],
  ["country", "Country is required."],
  ["city", "City is required."],
  ["professionalTitle", "Professional title is required."],
  ["professionalDescription", "Professional description is required."],
  ["availabilityStatus", "Availability status is required."],
  ["weeklyAvailability", "Weekly availability is required."],
  ["experienceLevel", "Experience level is required."],
];

const MAX_TEXT: readonly [keyof ProfileScalarValues, number, string][] = [
  ["country", PROFILE_LIMITS.country, "Country"],
  ["city", PROFILE_LIMITS.city, "City"],
  ["professionalTitle", PROFILE_LIMITS.professionalTitle, "Professional title"],
  [
    "professionalDescription",
    PROFILE_LIMITS.professionalDescription,
    "Professional description",
  ],
  [
    "availabilityStatus",
    PROFILE_LIMITS.availabilityStatus,
    "Availability status",
  ],
  [
    "weeklyAvailability",
    PROFILE_LIMITS.weeklyAvailability,
    "Weekly availability",
  ],
  ["experienceLevel", PROFILE_LIMITS.experienceLevel, "Experience level"],
];

const COUNTRY_CODE = /^[A-Z]{2}$/;

export const SKILLS_MESSAGE = `Add ${PROFILE_LIMITS.skillsMin} to ${PROFILE_LIMITS.skillsMax} skills with at most ${PROFILE_LIMITS.skillLength} characters each.`;
export const LANGUAGES_MESSAGE = `Add between ${PROFILE_LIMITS.languagesMin} and ${PROFILE_LIMITS.languagesMax} languages and select every language.`;
export const PORTFOLIOS_MIN_MESSAGE = "Add at least 1 portfolio project.";
export const PORTFOLIOS_MAX_MESSAGE = `You can add at most ${PROFILE_LIMITS.portfoliosMax} portfolio projects.`;
export const HOURLY_RATE_MESSAGE = `Hourly rate must be between ${formatCents(PROFILE_LIMITS.hourlyRateMinCents)} and ${formatCents(PROFILE_LIMITS.hourlyRateMaxCents)}.`;

const textValue = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

export const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol, hostname } = new URL(value);
    return (protocol === "http:" || protocol === "https:") && hostname !== "";
  } catch {
    return false;
  }
};

export const emptyProfileValues = (): FreelancerProfileValues => ({
  firstName: "",
  lastName: "",
  country: "",
  city: "",
  professionalTitle: "",
  professionalDescription: "",
  hourlyRate: DEFAULT_HOURLY_RATE,
  availabilityStatus: DEFAULT_AVAILABILITY_STATUS,
  weeklyAvailability: DEFAULT_WEEKLY_AVAILABILITY,
  experienceLevel: DEFAULT_EXPERIENCE_LEVEL,
  languages: [{ language: "English", proficiency: "Fluent" }],
  skills: [],
  portfolios: [],
});

export const portfolioToValue = (
  portfolio: FreelancerPortfolio,
): PortfolioValue => ({
  key: portfolio.id,
  title: portfolio.title,
  category: portfolio.category,
  description: portfolio.description,
  liveUrl: portfolio.liveUrl ?? "",
  coverUrl: portfolio.coverImage.url,
});

export const profileToValues = (
  profile: FreelancerProfile | null | undefined,
  account: { firstName: string; lastName: string; fallbackCountry: string },
): FreelancerProfileValues => {
  const base = emptyProfileValues();
  const names = { firstName: account.firstName, lastName: account.lastName };
  if (!profile) {
    return { ...base, ...names, country: account.fallbackCountry };
  }
  return {
    ...names,
    country: profile.country || account.fallbackCountry,
    city: profile.city,
    professionalTitle: profile.professionalTitle,
    professionalDescription: profile.professionalDescription,
    hourlyRate: centsToFormAmount(profile.hourlyRateCents),
    availabilityStatus: profile.availabilityStatus || base.availabilityStatus,
    weeklyAvailability: profile.weeklyAvailability || base.weeklyAvailability,
    experienceLevel: profile.experienceLevel || base.experienceLevel,
    languages:
      profile.languages.length > 0
        ? profile.languages.map((item) => ({ ...item }))
        : base.languages,
    skills: [...profile.skills],
    portfolios: profile.portfolios.map(portfolioToValue),
  };
};

export const validateHourlyRate = (amount: number): string | null => {
  if (!Number.isFinite(amount)) return "Hourly rate is required.";
  const cents = toCents(amount);
  if (cents === null) return "Use a plain amount with at most 2 decimals.";
  if (
    cents < PROFILE_LIMITS.hourlyRateMinCents ||
    cents > PROFILE_LIMITS.hourlyRateMaxCents
  ) {
    return HOURLY_RATE_MESSAGE;
  }
  return null;
};

export const validateSkill = (
  skill: string,
  current: readonly string[],
): string | null => {
  const value = skill.trim();
  if (!value) return null;
  if (value.length > PROFILE_LIMITS.skillLength) {
    return `A skill cannot be longer than ${PROFILE_LIMITS.skillLength} characters.`;
  }
  if (current.length >= PROFILE_LIMITS.skillsMax) {
    return `You can add at most ${PROFILE_LIMITS.skillsMax} skills.`;
  }
  return null;
};

export const addSkill = (
  current: readonly string[],
  skill: string,
): string[] => {
  const value = skill.trim();
  if (!value || validateSkill(value, current)) return [...current];
  if (current.some((item) => item.toLowerCase() === value.toLowerCase())) {
    return [...current];
  }
  return [...current, value];
};

const languagesError = (languages: readonly LanguageValue[]): string | null => {
  if (
    languages.length < PROFILE_LIMITS.languagesMin ||
    languages.length > PROFILE_LIMITS.languagesMax
  ) {
    return LANGUAGES_MESSAGE;
  }
  for (const item of languages) {
    const language = item.language.trim();
    const proficiency = item.proficiency.trim();
    if (!language || !proficiency) return "Select every language.";
    if (
      language.length > PROFILE_LIMITS.language ||
      proficiency.length > PROFILE_LIMITS.proficiency
    ) {
      return `Languages and proficiency must be at most ${PROFILE_LIMITS.language} characters.`;
    }
  }
  return null;
};

const skillsError = (skills: readonly string[]): string | null => {
  if (
    skills.length < PROFILE_LIMITS.skillsMin ||
    skills.length > PROFILE_LIMITS.skillsMax ||
    skills.some((skill) => {
      const value = skill.trim();
      return !value || value.length > PROFILE_LIMITS.skillLength;
    })
  ) {
    return SKILLS_MESSAGE;
  }
  return null;
};

export const validatePortfolioDraft = (
  draft: PortfolioDraft,
): PortfolioDraftErrors => {
  const errors: PortfolioDraftErrors = {};
  const title = draft.title.trim();
  const category = draft.category.trim();
  const description = draft.description.trim();
  const liveUrl = draft.liveUrl.trim();

  if (!title) errors.title = "Project title is required.";
  else if (title.length > PROFILE_LIMITS.portfolioTitle) {
    errors.title = `Project title must be at most ${PROFILE_LIMITS.portfolioTitle} characters.`;
  }

  if (!category) errors.category = "Category is required.";
  else if (category.length > PROFILE_LIMITS.portfolioCategory) {
    errors.category = `Category must be at most ${PROFILE_LIMITS.portfolioCategory} characters.`;
  }

  if (!description) errors.description = "Description is required.";
  else if (description.length < PROFILE_LIMITS.portfolioDescriptionMin) {
    errors.description = `Description must be at least ${PROFILE_LIMITS.portfolioDescriptionMin} characters.`;
  } else if (description.length > PROFILE_LIMITS.portfolioDescription) {
    errors.description = `Description must be at most ${PROFILE_LIMITS.portfolioDescription} characters.`;
  }

  if (liveUrl) {
    if (liveUrl.length > PROFILE_LIMITS.liveUrl) {
      errors.liveUrl = "Live link is too long.";
    } else if (!isHttpUrl(liveUrl)) {
      errors.liveUrl = "Enter a full URL, like https://example.com.";
    }
  }

  return errors;
};

const portfoliosError = (
  portfolios: readonly PortfolioValue[],
): string | null => {
  if (portfolios.length < PROFILE_LIMITS.portfoliosMin) {
    return PORTFOLIOS_MIN_MESSAGE;
  }
  if (portfolios.length > PROFILE_LIMITS.portfoliosMax) {
    return PORTFOLIOS_MAX_MESSAGE;
  }
  for (const [index, item] of portfolios.entries()) {
    const draftErrors = validatePortfolioDraft(item);
    const first = Object.values(draftErrors)[0];
    if (first) return `Project ${index + 1}: ${first}`;
    if (!item.coverUrl) return `Project ${index + 1}: Add a cover image.`;
  }
  if (newCoverBytes(portfolios) > NEW_COVERS_MAX_BYTES) {
    return "The new cover images are too large to save at once. Remove one and try again.";
  }
  return null;
};

export const validateProfileValues = (
  values: FreelancerProfileValues,
  knownCountries?: ReadonlySet<string>,
): ProfileFieldErrors => {
  const errors: ProfileFieldErrors = {};

  for (const [field, message] of REQUIRED_TEXT) {
    if (!textValue(values[field])) errors[field] = message;
  }

  for (const [field, max, label] of MAX_TEXT) {
    if (!errors[field] && textValue(values[field]).length > max) {
      errors[field] = `${label} must be at most ${max} characters.`;
    }
  }

  const description = textValue(values.professionalDescription);
  if (
    !errors.professionalDescription &&
    description.length < PROFILE_LIMITS.professionalDescriptionMin
  ) {
    errors.professionalDescription = `Professional description must be at least ${PROFILE_LIMITS.professionalDescriptionMin} characters.`;
  }

  const country = textValue(values.country).toUpperCase();
  if (
    !errors.country &&
    (!COUNTRY_CODE.test(country) ||
      (knownCountries !== undefined && !knownCountries.has(country)))
  ) {
    errors.country = "Select your country.";
  }

  const hourlyRate = validateHourlyRate(values.hourlyRate);
  if (hourlyRate) errors.hourlyRate = hourlyRate;

  const languages = languagesError(values.languages);
  if (languages) errors.languages = languages;

  const skills = skillsError(values.skills);
  if (skills) errors.skills = skills;

  const portfolios = portfoliosError(values.portfolios);
  if (portfolios) errors.portfolios = portfolios;

  return errors;
};

export const toProfileBody = (
  values: FreelancerProfileValues,
): FreelancerProfileBody => ({
  freelancerMetadata: {
    professionalTitle: values.professionalTitle.trim(),
    professionalDescription: values.professionalDescription.trim(),
    hourlyRateCents: toCents(values.hourlyRate) ?? 0,
    country: values.country.trim().toUpperCase(),
    city: values.city.trim(),
    availabilityStatus: values.availabilityStatus.trim(),
    weeklyAvailability: values.weeklyAvailability.trim(),
    experienceLevel: values.experienceLevel.trim(),
    languages: values.languages.map((item) => ({
      language: item.language.trim(),
      proficiency: item.proficiency.trim(),
    })),
    skills: values.skills.map((skill) => skill.trim()),
  },
  freelancerPortfolios: values.portfolios.map((item) => ({
    title: item.title.trim(),
    category: item.category.trim(),
    description: item.description.trim(),
    liveUrl: item.liveUrl.trim() || null,
    coverImage: { url: item.coverUrl },
  })),
});

export const hasNewCovers = (values: FreelancerProfileValues): boolean =>
  values.portfolios.some((item) => isNewCover(item.coverUrl));

const isScalarField = (value: string): value is keyof ProfileScalarValues =>
  SCALAR_FIELDS.some((field) => field === value);

const metadataField = (name: string | undefined): ProfileField | null => {
  if (!name) return null;
  if (name === "hourlyRateCents") return "hourlyRate";
  if (name === "languages" || name === "skills") return name;
  return isScalarField(name) ? name : null;
};

export const fieldErrorsFromApi = (
  errors: readonly ApiFieldError[] | undefined,
): ProfileFieldErrors => {
  const result: ProfileFieldErrors = {};
  for (const item of errors ?? []) {
    const segments = item.path.split(".").filter((part) => part !== "body");
    let field: ProfileField | null = null;
    let message = item.message;
    if (segments[0] === "freelancerMetadata") {
      field = metadataField(segments[1]);
    } else if (segments[0] === "freelancerPortfolios") {
      field = "portfolios";
      const index = Number(segments[1]);
      if (segments[1] !== undefined && Number.isInteger(index)) {
        message = `Project ${index + 1}: ${item.message}`;
      }
    }
    if (field && !result[field]) result[field] = message;
  }
  return result;
};

export const hasFieldErrors = (errors: ProfileFieldErrors): boolean =>
  Object.keys(errors).length > 0;

export interface SaveErrorFeedback {
  fieldErrors: ProfileFieldErrors;
  view: ApiErrorView;
  message: string;
  recheckSession: boolean;
}

export const saveErrorFeedback = (error: unknown): SaveErrorFeedback => {
  const outcome = classifyApiError(error);
  const view = describeApiError(error);
  const fieldErrors =
    outcome.kind === "domain" && isApiError(error)
      ? fieldErrorsFromApi(error.errors)
      : {};
  const message = hasFieldErrors(fieldErrors)
    ? "Please fix the highlighted fields before saving."
    : view.message;
  return {
    fieldErrors,
    view,
    message,
    recheckSession: outcome.kind === "signed-out",
  };
};

export const mergeSavedProfile = (
  current: FreelancerProfile | null | undefined,
  saved: FreelancerProfileSaved,
): FreelancerProfile | null => {
  if (!current) return null;
  return {
    ...current,
    availabilityStatus: saved.availabilityStatus,
    city: saved.city,
    country: saved.country,
    experienceLevel: saved.experienceLevel,
    hourlyRateCents: saved.hourlyRateCents,
    identityVerified: saved.identityVerified,
    joinedAt: saved.joinedAt ?? current.joinedAt,
    languages: saved.languages,
    portfolios: saved.portfolios,
    professionalDescription: saved.professionalDescription,
    professionalTitle: saved.professionalTitle,
    skills: saved.skills,
    weeklyAvailability: saved.weeklyAvailability,
  };
};

export type ProfileScreen =
  "loading" | "error" | "form" | "preview" | "onboarding-redirect";

export const profileScreen = (input: {
  editing: boolean;
  userLoaded: boolean;
  status: "pending" | "error" | "success";
  profile: FreelancerProfile | null | undefined;
}): ProfileScreen => {
  if (!input.userLoaded || input.status === "pending") return "loading";
  if (input.status === "error") return "error";
  if (input.editing) return "form";
  return input.profile ? "preview" : "onboarding-redirect";
};

export interface ProfileStrengthInput {
  hasImage: boolean;
  firstName: string | null | undefined;
  lastName: string | null | undefined;
  country: string | null | undefined;
  city: string | null | undefined;
  professionalTitle: string | null | undefined;
  professionalDescription: string | null | undefined;
  hourlyRate: number | null | undefined;
  availabilityStatus: string | null | undefined;
  weeklyAvailability: string | null | undefined;
  experienceLevel: string | null | undefined;
  skillCount: number;
  languageCount: number;
  portfolioCount: number;
}

export interface ProfileStrength {
  percent: number;
  suggestions: string[];
}

const SKILLS_TARGET = 10;
const LANGUAGES_TARGET = 3;
const PORTFOLIOS_TARGET = 3;

export const profileStrength = (
  input: ProfileStrengthInput,
): ProfileStrength => {
  const personal = [input.firstName, input.lastName, input.country, input.city];
  const professional = [
    input.professionalTitle,
    input.professionalDescription,
    input.hourlyRate,
    input.availabilityStatus,
    input.weeklyAvailability,
    input.experienceLevel,
  ];
  const raw =
    (input.hasImage ? 10 : 0) +
    personal.filter(Boolean).length * 3.75 +
    professional.filter(Boolean).length * 5 +
    Math.min(input.skillCount / SKILLS_TARGET, 1) * 15 +
    Math.min(input.languageCount / LANGUAGES_TARGET, 1) * 10 +
    Math.min(input.portfolioCount / PORTFOLIOS_TARGET, 1) * 20;
  const suggestions = [
    !input.hasImage && "Add a real profile photo.",
    personal.some((field) => !field) && "Complete your personal details.",
    professional.some((field) => !field) &&
      "Complete every professional field.",
    input.skillCount < SKILLS_TARGET &&
      `Add ${SKILLS_TARGET - input.skillCount} more skills.`,
    input.languageCount < LANGUAGES_TARGET &&
      `Add ${LANGUAGES_TARGET - input.languageCount} more languages.`,
    input.portfolioCount < PORTFOLIOS_TARGET &&
      `Add ${PORTFOLIOS_TARGET - input.portfolioCount} more portfolio projects.`,
  ].filter((item): item is string => typeof item === "string");
  return { percent: Number(raw.toFixed(2)), suggestions };
};

export const strengthInputFromProfile = (
  profile: FreelancerProfile | null | undefined,
  account: {
    hasImage: boolean;
    firstName: string | null | undefined;
    lastName: string | null | undefined;
  },
): ProfileStrengthInput => ({
  hasImage: account.hasImage,
  firstName: account.firstName,
  lastName: account.lastName,
  country: profile?.country,
  city: profile?.city,
  professionalTitle: profile?.professionalTitle,
  professionalDescription: profile?.professionalDescription,
  hourlyRate: profile ? profile.hourlyRateCents : null,
  availabilityStatus: profile?.availabilityStatus,
  weeklyAvailability: profile?.weeklyAvailability,
  experienceLevel: profile?.experienceLevel,
  skillCount: profile?.skills.length ?? 0,
  languageCount: profile?.languages.filter((item) => item.language).length ?? 0,
  portfolioCount: profile?.portfolios.length ?? 0,
});
