"use client";

import { Icon } from "@iconify/react";
import Link from "next/link";
import { useForm, useWatch } from "react-hook-form";
import React, { SubmitEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { DashboardHeader } from "../_components/dashboard/dashboard-header";
import { useUser } from "@clerk/nextjs";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { formatCents } from "@onemarketplace/api-client";
import {
  describeApiError,
  formatMonthYear,
  talentLocation,
  useApiConfig,
} from "@onemarketplace/web-core";
import { ProfileSkeleton } from "./profile-skelton";
import { countries } from "@/utils/countries";
import { UserResource } from "@clerk/nextjs/types";
import { ApiErrorState } from "../_components/feedback/api-error-state";
import {
  useFreelancerProfile,
  useRecheckSessionOnSignedOut,
  useSaveFreelancerProfile,
} from "../hooks/use-freelancer-profile";
import {
  addSkill as appendSkill,
  hasFieldErrors,
  isHttpUrl,
  ONBOARDING_PATH,
  PROFILE_LIMITS,
  PROFILE_PATH,
  PORTFOLIOS_MIN_MESSAGE,
  profileScreen,
  profileStrength,
  profileToValues,
  saveErrorFeedback,
  SKILLS_MESSAGE,
  toProfileBody,
  validatePortfolioDraft,
  validateProfileValues,
  validateSkill,
  type FreelancerProfile,
  type LanguageValue,
  type PortfolioValue,
  type ProfileField,
  type ProfileFieldErrors,
  type ProfileScalarValues,
} from "@/lib/freelancer-profile";
import {
  COVER_ACCEPT,
  newCoverBytes,
  validateCoverFile,
} from "@/lib/portfolio-images";
import { recheckSession } from "@/lib/profile-cache";

const KNOWN_COUNTRIES: ReadonlySet<string> = new Set(
  countries.map((country) => country.code),
);

const countryName = (code: string) =>
  countries.find((country) => country.code === code)?.name;

const linkOrNull = (value: string | null | undefined): string | null =>
  value && isHttpUrl(value) ? value : null;

const languageOptions = [
  "Arabic",
  "Bengali",
  "Chinese",
  "Dutch",
  "English",
  "French",
  "German",
  "Hindi",
  "Indonesian",
  "Italian",
  "Japanese",
  "Korean",
  "Malay",
  "Portuguese",
  "Russian",
  "Spanish",
  "Thai",
  "Turkish",
  "Ukrainian",
  "Vietnamese",
];

const inputClass =
  "h-12 w-full rounded-xl border border-black/10 bg-white px-3.5 text-sm outline-none transition placeholder:text-[#a1a59e] focus:border-[#71936e] focus:ring-3 focus:ring-[#71936e]/10";
const labelClass = "grid gap-2 text-sm font-semibold text-[#343833]";

const readFileAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

function SectionCard({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-24 rounded-2xl border border-black/8 bg-white p-5 sm:p-7"
    >
      <div className="border-b border-black/7 pb-5">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        <p className="mt-1.5 text-sm leading-6 text-[#747a72]">{description}</p>
      </div>
      <div className="pt-6">{children}</div>
    </section>
  );
}

function ProfilePreview({
  user,
  profileMetaData,
}: {
  user: UserResource | undefined | null;
  profileMetaData: FreelancerProfile;
}) {
  const jobsList = profileMetaData.workHistory;

  const completedCount = jobsList.filter(
    (job) => job.status === "COMPLETED",
  ).length;
  const ongoingCount = jobsList.filter((job) => job.status === "ACTIVE").length;

  return (
    <div className="min-h-svh bg-[#f4f6f2] font-(family-name:--font-dm-sans) text-[#242724]">
      <DashboardHeader />
      <main className="mx-auto max-w-360 px-5 py-8 sm:px-8 lg:py-10">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-sm font-semibold text-[#587855] hover:underline"
            >
              <Icon icon="solar:arrow-left-linear" width="18" />
              Back to dashboard
            </Link>
            <p className="mt-3 text-xs font-semibold tracking-[0.14em] text-[#6f766d] uppercase">
              My public profile
            </p>
          </div>
          <Link
            href="/profile/edit"
            className="inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#252724] px-5 text-sm font-semibold text-white hover:bg-[#3b3e39]"
          >
            <Icon icon="solar:pen-new-square-linear" width="18" />
            Edit profile
          </Link>
        </div>

        <div className="mt-6 grid items-start gap-6 lg:grid-cols-[290px_minmax(0,1fr)]">
          <aside className="grid gap-5 lg:sticky lg:top-24">
            <section className="rounded-3xl border border-black/8 bg-white p-6 text-center">
              <div className="relative mx-auto w-28">
                <Image
                  width={90}
                  height={90}
                  src={user?.imageUrl || ""}
                  alt={user?.firstName || ""}
                  className="rounded-full h-28 w-28 object-cover"
                />
              </div>
              <h1 className="mt-2 inline-flex items-center gap-2 text-2xl font-semibold tracking-[-0.035em]">
                {user?.fullName}
                {profileMetaData?.identityVerified && (
                  <Icon
                    icon="solar:verified-check-bold"
                    width="21"
                    className="text-[#5d895a]"
                  />
                )}
              </h1>
              <p className="mt-2 text-sm leading-6 text-[#656b63]">
                {profileMetaData.professionalTitle}
              </p>
              <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-[#777c74]">
                <Icon icon="solar:map-point-linear" width="16" />
                {talentLocation(profileMetaData, countryName)}
              </p>

              <div className="mt-6 grid grid-cols-3 border-y border-black/7 py-4">
                <div>
                  <strong className="block">
                    {profileMetaData.stats.jobSuccessScore > 0
                      ? `${profileMetaData.stats.jobSuccessScore}%`
                      : "0"}
                  </strong>
                  <span className="mt-1 block text-[10px] text-[#858a82]">
                    Job success
                  </span>
                </div>
                <div className="border-x border-black/7">
                  <strong className="block">
                    {profileMetaData.stats.rating !== null &&
                    profileMetaData.stats.rating > 0
                      ? profileMetaData.stats.rating.toFixed(1)
                      : "0"}
                  </strong>
                  <span className="mt-1 block text-[10px] text-[#858a82]">
                    Rating
                  </span>
                </div>
                <div>
                  <strong className="block">{jobsList.length}</strong>
                  <span className="mt-1 block text-[10px] text-[#858a82]">
                    Projects
                  </span>
                </div>
              </div>

              <div className="mt-5 text-left">
                <p className="text-xs font-semibold tracking-wide text-[#7b8078] uppercase">
                  Availability
                </p>
                <p className="mt-2 flex items-center gap-2 text-sm font-medium">
                  <span className="h-2 w-2 rounded-full bg-[#59a05d]" />
                  {profileMetaData.weeklyAvailability}
                </p>
                <p className="mt-4 text-xs font-semibold tracking-wide text-[#7b8078] uppercase">
                  Languages
                </p>
                {profileMetaData.languages.map((language) => (
                  <p
                    key={language.language}
                    className="mt-2 text-sm text-[#656b63]"
                  >
                    {language.language} - {language.proficiency}
                  </p>
                ))}
              </div>
            </section>

            <section className="rounded-2xl border border-[#d2dfcf] bg-[#edf4ea] p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#476f44]">
                <Icon icon="solar:shield-check-bold" width="20" />
                Account Verification Status
              </div>
              <div className="mt-4 grid gap-3 text-xs text-[#657063]">
                <p className="flex items-center gap-2">
                  <Icon
                    icon="solar:check-circle-bold"
                    width="15"
                    className="text-[#5d895a]"
                  />
                  Email verified
                </p>

                {profileMetaData.identityVerified && (
                  <p className="flex items-center gap-2">
                    <Icon
                      icon="solar:check-circle-bold"
                      width="15"
                      className="text-[#5d895a]"
                    />
                    Personal Identity Verified
                  </p>
                )}
              </div>
            </section>
          </aside>

          <div className="grid gap-5">
            <section className="rounded-3xl border border-black/8 bg-white p-6 sm:p-8">
              <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-start">
                <div>
                  <p className="text-xs font-semibold tracking-[0.14em] text-[#5c8159] uppercase">
                    {profileMetaData.availabilityStatus} for selected projects
                  </p>
                  <h2 className="mt-3 max-w-2xl text-3xl leading-tight font-semibold tracking-[-0.04em]">
                    {profileMetaData.professionalTitle}
                  </h2>
                </div>
                <div className="shrink-0 text-left sm:text-right">
                  <p className="text-xs text-[#7c8179]">Hourly rate</p>
                  <p className="mt-1 text-xl font-semibold">
                    {formatCents(profileMetaData.hourlyRateCents)}
                    <span className="text-sm font-medium text-[#7c8179]">
                      /hr
                    </span>
                  </p>
                </div>
              </div>
              <div className="mt-6 space-y-4 text-sm leading-7 text-[#626860]">
                <p>{profileMetaData.professionalDescription}</p>
              </div>
              <div className="mt-6 flex flex-wrap gap-2">
                {profileMetaData.skills.map((skill) => (
                  <span
                    key={skill}
                    className="rounded-xl bg-[#edf2eb] px-3 py-2 text-xs font-medium text-[#4f584d]"
                  >
                    {skill}
                  </span>
                ))}
              </div>
            </section>

            <section className="rounded-3xl border border-black/8 bg-white p-6 sm:p-8">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold tracking-[0.14em] text-[#6e756c] uppercase">
                    Selected work
                  </p>
                  <h2 className="mt-2 text-2xl font-semibold tracking-[-0.035em]">
                    Portfolio
                  </h2>
                </div>
                <span className="text-xs text-[#838880]">
                  {profileMetaData.portfolios.length} projects
                </span>
              </div>
              <div className="mt-6 grid gap-4 md:grid-cols-2">
                {profileMetaData.portfolios.map((project) => {
                  const liveUrl = linkOrNull(project.liveUrl);
                  return (
                    <article
                      key={project.id}
                      className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-black/9 bg-white transition duration-200 hover:-translate-y-0.5 hover:border-black/14 hover:shadow hover:shadow-black/2"
                    >
                      <div
                        className="relative aspect-video overflow-hidden bg-[#e4ead8] bg-cover bg-center"
                        style={{
                          backgroundImage: `url(${JSON.stringify(project.coverImage.url)})`,
                        }}
                      >
                        <div className="absolute inset-0 bg-linear-to-t from-black/28 via-transparent to-transparent opacity-70" />
                      </div>
                      <div className="flex flex-1 flex-col p-5">
                        <p className="text-[10px] font-semibold tracking-[0.12em] text-[#62805f] uppercase">
                          {project.category}
                        </p>
                        <h3 className="mt-2 line-clamp-2 text-base font-semibold tracking-[-0.015em] text-[#292d28]">
                          {project.title}
                        </h3>
                        <p className="mt-2 line-clamp-3 text-xs leading-5 text-[#777c74]">
                          {project.description}
                        </p>
                        <div className="mt-5 border-t border-black/7 pt-4">
                          {liveUrl ? (
                            <a
                              href={liveUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#52784f] transition hover:text-[#365f34]"
                            >
                              View live project
                              <Icon
                                icon="solar:arrow-right-up-linear"
                                width="15"
                              />
                            </a>
                          ) : (
                            <span className="text-xs text-[#969b94]">
                              Portfolio case study
                            </span>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>

            <section className="rounded-3xl border border-black/8 bg-white p-6 sm:p-8">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold tracking-[0.14em] text-[#6e756c] uppercase">
                    Work history
                  </p>
                  <h2 className="mt-2 text-2xl font-semibold tracking-[-0.035em]">
                    Completed & ongoing jobs
                  </h2>
                </div>
                <span className="text-xs text-[#838880]">
                  {completedCount} completed · {ongoingCount} in progress
                </span>
              </div>
              <div className="mt-6 overflow-hidden rounded-2xl border border-black/8">
                {jobsList.length === 0 && (
                  <p className="p-8 text-center text-sm text-[#838980]">
                    No completed work yet.
                  </p>
                )}
                {jobsList.map((job, index) => {
                  const isOngoing = job.status === "ACTIVE";
                  const isCompleted = job.status === "COMPLETED";
                  const formattedDate = formatMonthYear(
                    job.completed,
                    "Recently",
                  );

                  return (
                    <article
                      key={job.id || index}
                      className={`p-5 sm:p-6 ${index ? "border-t border-black/7" : ""}`}
                    >
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="font-semibold">{job.title}</h3>
                            {isOngoing && (
                              <span className="rounded-md bg-[#edf4ea] px-2 py-0.5 text-[10px] font-semibold text-[#52784f]">
                                In progress
                              </span>
                            )}
                          </div>
                          <p className="mt-1.5 text-xs text-[#7b8078]">
                            {job.client} ·{" "}
                            {isOngoing
                              ? "Ongoing project"
                              : `Completed ${formattedDate}`}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          {isCompleted &&
                            job.clientHasReviewed &&
                            job.freelancerHasReviewed &&
                            job.rating !== null &&
                            job.rating > 0 && (
                              <span className="text-sm font-semibold text-[#d1a238]">
                                ★{" "}
                                <span className="text-[#30342f]">
                                  {job.rating.toFixed(1)}
                                </span>
                              </span>
                            )}
                          <span className="text-sm font-semibold">
                            {formatCents(job.amountCents)}
                          </span>
                        </div>
                      </div>

                      {isOngoing ? (
                        <p className="mt-3 text-xs italic text-[#7b8078]">
                          Job is currently in progress.
                        </p>
                      ) : isCompleted &&
                        job.clientHasReviewed &&
                        job.freelancerHasReviewed ? (
                        <blockquote className="mt-4 border-l-2 border-[#b8ceb4] pl-4 text-sm leading-6 text-[#687067]">
                          “{job.review}”
                        </blockquote>
                      ) : isCompleted &&
                        job.clientHasReviewed &&
                        !job.freelancerHasReviewed ? (
                        <div className="mt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-2xl border border-[#e2dac6] bg-[#faf5e8] p-4 text-xs text-[#7c6328]">
                          <div className="flex items-center gap-2">
                            <Icon
                              icon="solar:lock-keyhole-bold"
                              width="18"
                              className="text-[#9e7c33] shrink-0"
                            />
                            <span>
                              Please leave a review for the client to preview
                              the client&apos;s review.
                            </span>
                          </div>
                          <Link
                            href={`/contracts?contractId=${job.id}`}
                            className="inline-flex h-8 items-center rounded-lg bg-[#252724] px-3 font-semibold text-white transition hover:bg-[#3b3e39] shrink-0"
                          >
                            Leave review
                          </Link>
                        </div>
                      ) : isCompleted && !job.clientHasReviewed ? (
                        <div className="mt-3 flex items-center justify-between gap-2 text-xs text-[#838880]">
                          <span>No review left by client yet.</span>
                          {!job.freelancerHasReviewed && (
                            <Link
                              href={`/contracts?contractId=${job.id}`}
                              className="font-semibold text-[#52784f] underline"
                            >
                              Leave review for client
                            </Link>
                          )}
                        </div>
                      ) : null}

                      {job.skills && job.skills.length > 0 && (
                        <div className="mt-4 flex flex-wrap gap-2">
                          {job.skills.map((skill: string) => (
                            <span
                              key={skill}
                              className="rounded-lg bg-[#f0f2ee] px-2.5 py-1.5 text-[11px] font-medium text-[#656b63]"
                            >
                              {skill}
                            </span>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
              <Link
                href={"/contracts"}
                className="mt-5 inline-block cursor-pointer text-sm font-semibold text-[#52784f] hover:underline"
              >
                View all contracts
              </Link>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}

export function ProfileEditor({
  initialEditing = false,
}: {
  initialEditing?: boolean;
}) {
  const { user, isLoaded } = useUser();
  const router = useRouter();
  const profileQuery = useFreelancerProfile(Boolean(user));
  useRecheckSessionOnSignedOut(profileQuery.error);
  const screen = profileScreen({
    editing: initialEditing,
    userLoaded: isLoaded && Boolean(user),
    status: profileQuery.status,
    profile: profileQuery.data,
  });

  useEffect(() => {
    if (screen === "onboarding-redirect") router.replace(ONBOARDING_PATH);
  }, [screen, router]);

  if (screen === "error") {
    return (
      <ApiErrorState
        view={describeApiError(profileQuery.error)}
        onRetry={() => void profileQuery.refetch()}
        retrying={profileQuery.isFetching}
      />
    );
  }

  if (screen === "preview" && profileQuery.data) {
    return <ProfilePreview user={user} profileMetaData={profileQuery.data} />;
  }

  if (screen !== "form" || !user) {
    return <ProfileSkeleton editing={initialEditing} />;
  }

  return <ProfileForm user={user} profile={profileQuery.data ?? null} />;
}

const clerkCountry = (user: UserResource): string => {
  const value = user.unsafeMetadata?.country;
  return typeof value === "string" && KNOWN_COUNTRIES.has(value) ? value : "";
};

function ProfileForm({
  user,
  profile,
}: {
  user: UserResource;
  profile: FreelancerProfile | null;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { role, scope } = useApiConfig();
  const saveProfile = useSaveFreelancerProfile();
  const [initialValues] = useState(() =>
    profileToValues(profile, {
      firstName: user.firstName ?? "",
      lastName: user.lastName ?? "",
      fallbackCountry: clerkCountry(user),
    }),
  );
  const {
    register,
    handleSubmit,
    control,
    formState: { isDirty },
  } = useForm<ProfileScalarValues>({
    mode: "onChange",
    defaultValues: {
      firstName: initialValues.firstName,
      lastName: initialValues.lastName,
      country: initialValues.country,
      city: initialValues.city,
      professionalTitle: initialValues.professionalTitle,
      professionalDescription: initialValues.professionalDescription,
      hourlyRate: initialValues.hourlyRate,
      availabilityStatus: initialValues.availabilityStatus,
      weeklyAvailability: initialValues.weeklyAvailability,
      experienceLevel: initialValues.experienceLevel,
    },
  });
  const [activeSection, setActiveSection] = useState("profile-details");
  const [skills, setSkills] = useState<string[]>(initialValues.skills);
  const [skillInput, setSkillInput] = useState("");
  const [portfolio, setPortfolio] = useState<PortfolioValue[]>(
    initialValues.portfolios,
  );
  const [languages, setLanguages] = useState<LanguageValue[]>(
    initialValues.languages,
  );
  const [showPortfolioForm, setShowPortfolioForm] = useState(false);
  const [coverImagePreview, setCoverImagePreview] = useState("");
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState("");
  const [fieldErrors, setFieldErrors] = useState<ProfileFieldErrors>({});
  const [saveError, setSaveError] = useState<{
    message: string;
    reference: string | null;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [savedDynamicValues] = useState(() =>
    JSON.stringify({
      skills: initialValues.skills,
      languages: initialValues.languages,
      portfolio: initialValues.portfolios,
    }),
  );

  const isIdentityVerified = Boolean(profile?.identityVerified);

  const clearFieldError = (field: ProfileField) =>
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });

  const clearOnChange = (field: keyof ProfileScalarValues) => ({
    onChange: () => clearFieldError(field),
  });

  const updateLanguage = (index: number, update: Partial<LanguageValue>) => {
    setLanguages((current) =>
      current.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...update } : item,
      ),
    );
    clearFieldError("languages");
  };

  const addLanguage = () => {
    if (
      languages.length < PROFILE_LIMITS.languagesMax &&
      languages.every((item) => item.language)
    ) {
      setLanguages((current) => [
        ...current,
        { language: "", proficiency: "Conversational" },
      ]);
    }
  };

  const addSkill = () => {
    const message = validateSkill(skillInput, skills);
    if (message) {
      setFieldErrors((current) => ({ ...current, skills: message }));
      toast.error(message);
      return;
    }

    const updatedSkills = appendSkill(skills, skillInput);
    if (updatedSkills.length !== skills.length) {
      setSkills(updatedSkills);
      setSkillInput("");
      if (updatedSkills.length >= PROFILE_LIMITS.skillsMin) {
        clearFieldError("skills");
      }
    }
  };

  const closePortfolioForm = () => {
    setShowPortfolioForm(false);
    setCoverImagePreview("");
  };

  const addPortfolio = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const draft = {
      title: String(data.get("title") ?? ""),
      category: String(data.get("category") ?? ""),
      description: String(data.get("description") ?? ""),
      liveUrl: String(data.get("live_url") ?? ""),
    };
    const draftError = Object.values(validatePortfolioDraft(draft))[0];
    if (draftError) {
      toast.error(draftError);
      return;
    }

    const coverImage = data.get("cover_image");
    if (!(coverImage instanceof File) || !coverImage.size) {
      toast.error("Please select a portfolio cover image.");
      return;
    }

    const coverError = validateCoverFile(coverImage, newCoverBytes(portfolio));
    if (coverError) {
      toast.error(coverError);
      return;
    }

    let coverUrl: string;
    try {
      coverUrl = await readFileAsDataUrl(coverImage);
    } catch {
      toast.error("The cover image could not be read.");
      return;
    }

    setPortfolio((current) => [
      ...current,
      {
        key: crypto.randomUUID(),
        title: draft.title.trim(),
        category: draft.category.trim(),
        description: draft.description.trim(),
        liveUrl: draft.liveUrl.trim(),
        coverUrl,
      },
    ]);
    clearFieldError("portfolios");
    closePortfolioForm();
  };

  const updateAvatar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      toast.error("Profile photos must be 5 MB or smaller");
      return;
    }

    setAvatarPreviewUrl(URL.createObjectURL(file));

    try {
      await user.setProfileImage({ file });
      await user.reload();
      toast.success("Profile photo updated.");
    } catch {
      toast.error("The profile photo could not be updated.");
      setAvatarPreviewUrl("");
    }

    event.target.value = "";
  };

  useEffect(
    () => () => {
      if (avatarPreviewUrl) URL.revokeObjectURL(avatarPreviewUrl);
    },
    [avatarPreviewUrl],
  );

  useEffect(
    () => () => {
      if (coverImagePreview) URL.revokeObjectURL(coverImagePreview);
    },
    [coverImagePreview],
  );

  const onSubmit = async (scalars: ProfileScalarValues) => {
    const lockedScalars = isIdentityVerified
      ? {
          ...scalars,
          firstName: initialValues.firstName,
          lastName: initialValues.lastName,
          country: initialValues.country,
          city: initialValues.city,
        }
      : scalars;
    const values = {
      ...lockedScalars,
      languages,
      skills,
      portfolios: portfolio,
    };
    const localErrors = validateProfileValues(values, KNOWN_COUNTRIES);
    setSaveError(null);

    if (hasFieldErrors(localErrors)) {
      setFieldErrors(localErrors);
      toast.error("Please fix the highlighted fields before saving.");
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      if (!isIdentityVerified) {
        try {
          await user.update({
            firstName: values.firstName.trim(),
            lastName: values.lastName.trim(),
            unsafeMetadata: {
              ...user.unsafeMetadata,
              country: values.country,
            },
          });
        } catch {
          const message = "Your name could not be updated. Please try again.";
          setSaveError({ message, reference: null });
          toast.error(message);
          return;
        }
      }

      try {
        await saveProfile.mutateAsync(toProfileBody(values));
      } catch (error) {
        const feedback = saveErrorFeedback(error);
        setFieldErrors(feedback.fieldErrors);
        setSaveError({
          message: feedback.message,
          reference: feedback.view.reference,
        });
        toast.error(feedback.message);
        if (feedback.recheckSession) {
          void recheckSession(queryClient, { role, scope });
        }
        return;
      }

      toast.success("Profile saved successfully.");
      router.push(PROFILE_PATH);
    } finally {
      setSubmitting(false);
    }
  };

  const hasDynamicChanges =
    JSON.stringify({ skills, languages, portfolio }) !== savedDynamicValues;

  const canSave =
    (isDirty || hasDynamicChanges || profile === null) && !submitting;

  const formValues = useWatch({ control });

  const strength = profileStrength({
    hasImage: user.hasImage,
    firstName: formValues.firstName,
    lastName: formValues.lastName,
    country: formValues.country,
    city: formValues.city,
    professionalTitle: formValues.professionalTitle,
    professionalDescription: formValues.professionalDescription,
    hourlyRate: formValues.hourlyRate,
    availabilityStatus: formValues.availabilityStatus,
    weeklyAvailability: formValues.weeklyAvailability,
    experienceLevel: formValues.experienceLevel,
    skillCount: skills.length,
    languageCount: languages.filter((item) => item.language).length,
    portfolioCount: portfolio.length,
  });

  useEffect(() => {
    const sectionIds = [
      "profile-details",
      "professional",
      "skills",
      "portfolio",
    ];
    const sections = sectionIds
      .map((id) => document.getElementById(id))
      .filter((section): section is HTMLElement => Boolean(section));

    const observer = new IntersectionObserver(
      (entries) => {
        const visibleSection = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];

        if (visibleSection) {
          setActiveSection(visibleSection.target.id);
        }
      },
      {
        rootMargin: "-18% 0px -62% 0px",
        threshold: [0, 0.1, 0.25, 0.5],
      },
    );

    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);

  return (
    <div className="min-h-svh bg-[#f4f6f2] font-(family-name:--font-dm-sans) text-[#242724]">
      <DashboardHeader />
      <main className="mx-auto max-w-360 px-5 py-8 sm:px-8 lg:py-10">
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div>
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-sm font-semibold text-[#587855] hover:underline"
            >
              <Icon icon="solar:arrow-left-linear" width="18" />
              Back to dashboard
            </Link>
            <h1 className="mt-4 text-3xl font-semibold tracking-[-0.045em] sm:text-4xl">
              My profile
            </h1>
            <p className="mt-2 text-sm text-[#72776f]">
              Keep your profile complete, credible, and ready for the right
              clients.
            </p>
          </div>
          <Link
            href="/my-profile"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-black/10 bg-white px-4 text-sm font-semibold hover:bg-black/3"
          >
            Preview public profile
            <Icon icon="solar:arrow-right-up-linear" width="18" />
          </Link>
        </div>

        <div className="mt-8 grid items-start gap-6 xl:grid-cols-[260px_minmax(0,1fr)]">
          <aside className="grid gap-5 xl:sticky xl:top-24">
            <section className="rounded-2xl border border-black/8 bg-white p-5 text-center">
              <div className="relative mx-auto h-24 w-24">
                <Image
                  width={90}
                  height={90}
                  src={avatarPreviewUrl || user?.imageUrl || ""}
                  alt={user?.firstName || ""}
                  className="rounded-full h-24 w-24 object-cover"
                />
                <label
                  aria-label="Change profile photo"
                  className="absolute right-0 bottom-0 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-2 border-white bg-[#252724] text-white"
                >
                  <Icon icon="solar:camera-linear" width="16" />
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={updateAvatar}
                    className="sr-only"
                  />
                </label>
              </div>
              <h2 className="mt-4 flex items-center justify-center gap-1.5 text-lg font-semibold">
                {user?.fullName}
                {isIdentityVerified && (
                  <Icon
                    icon="solar:verified-check-bold"
                    width="18"
                    className="text-[#5d895a]"
                  />
                )}
              </h2>
              <p className="mt-1 text-xs text-[#777c74]">
                {profile?.professionalTitle}
              </p>
              <div className="mt-5 flex items-center justify-between text-xs">
                <span className="font-medium">Profile strength</span>
                <span className="flex items-center gap-1.5">
                  <strong className="text-[#52784f]">
                    {strength.percent}%
                  </strong>
                  {strength.percent < 100 && (
                    <span className="group relative">
                      <button
                        type="button"
                        aria-label="How to complete your profile"
                        className="flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-[#789075] text-[10px] font-bold text-[#52784f]"
                      >
                        ?
                      </button>
                      <span className="pointer-events-none absolute right-0 bottom-6 z-20 hidden w-56 rounded-xl bg-[#252724] p-3 text-left text-[11px] leading-5 font-normal text-white shadow-xl group-hover:block group-focus-within:block">
                        <strong className="mb-1 block font-semibold">
                          Reach 100%
                        </strong>
                        {strength.suggestions.map((suggestion) => (
                          <span
                            key={suggestion}
                            className="block text-white/75"
                          >
                            • {suggestion}
                          </span>
                        ))}
                      </span>
                    </span>
                  )}
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#e6e9e3]">
                <div
                  className="h-full rounded-full bg-[#648b61] transition-all"
                  style={{ width: `${strength.percent}%` }}
                />
              </div>
            </section>

            <nav className="rounded-2xl border border-black/8 bg-white p-2 text-sm">
              {[
                ["profile-details", "solar:user-linear", "Profile details"],
                ["professional", "solar:case-round-linear", "Professional"],
                ["skills", "solar:stars-minimalistic-linear", "Skills"],
                ["portfolio", "solar:gallery-wide-linear", "Portfolio"],
              ].map(([href, icon, label]) => (
                <a
                  key={href}
                  href={`#${href}`}
                  aria-current={activeSection === href ? "location" : undefined}
                  onClick={() => setActiveSection(href)}
                  className={`flex items-center gap-3 rounded-xl px-3 py-3 font-medium transition ${
                    activeSection === href
                      ? "bg-[#edf4ea] text-[#4e774b]"
                      : "text-[#686d65] hover:bg-[#f0f4ee] hover:text-[#4e774b]"
                  }`}
                >
                  <Icon icon={icon} width="19" />
                  {label}
                </a>
              ))}
            </nav>
          </aside>

          <form
            onSubmit={handleSubmit(onSubmit)}
            className="grid gap-5"
            noValidate
          >
            <SectionCard
              id="profile-details"
              title="Profile details"
              description="The personal information clients see when reviewing your profile."
            >
              {isIdentityVerified && (
                <div className="mb-5 flex items-center gap-2 rounded-xl border border-[#d2dfcf] bg-[#edf4ea] px-4 py-3 text-xs text-[#476f44]">
                  <Icon icon="solar:lock-keyhole-bold" width="16" />
                  Your name, country, and city are locked because your identity
                  is verified.
                </div>
              )}
              <div className="grid gap-5 sm:grid-cols-2">
                <label className={labelClass}>
                  First name *
                  <input
                    className={`${inputClass} disabled:cursor-not-allowed disabled:bg-black/3 disabled:text-[#8a8f87]`}
                    disabled={isIdentityVerified}
                    {...register("firstName", clearOnChange("firstName"))}
                  />
                  {fieldErrors.firstName && (
                    <span className="text-xs font-medium text-[#a44c4c]">
                      {fieldErrors.firstName}
                    </span>
                  )}
                </label>
                <label className={labelClass}>
                  Last name *
                  <input
                    className={`${inputClass} disabled:cursor-not-allowed disabled:bg-black/3 disabled:text-[#8a8f87]`}
                    disabled={isIdentityVerified}
                    {...register("lastName", clearOnChange("lastName"))}
                  />
                  {fieldErrors.lastName && (
                    <span className="text-xs font-medium text-[#a44c4c]">
                      {fieldErrors.lastName}
                    </span>
                  )}
                </label>
                <label className={labelClass}>
                  Country *
                  <select
                    {...register("country", clearOnChange("country"))}
                    disabled={isIdentityVerified}
                    className="mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3 text-sm font-normal outline-none focus:border-[#6e916a] disabled:cursor-not-allowed disabled:bg-black/3 disabled:text-[#8a8f87]"
                  >
                    <option value="" disabled>
                      Select your country
                    </option>
                    {countries.map((country) => (
                      <option value={country.code} key={country.code}>
                        {country.name}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.country && (
                    <span className="text-xs font-medium text-[#a44c4c]">
                      {fieldErrors.country}
                    </span>
                  )}
                </label>
                <label className={labelClass}>
                  City *
                  <input
                    className={`${inputClass} disabled:cursor-not-allowed disabled:bg-black/3 disabled:text-[#8a8f87]`}
                    placeholder="New York"
                    disabled={isIdentityVerified}
                    {...register("city", clearOnChange("city"))}
                  />
                  {fieldErrors.city && (
                    <span className="text-xs font-medium text-[#a44c4c]">
                      {fieldErrors.city}
                    </span>
                  )}
                </label>
                <div className="grid gap-3 sm:col-span-2">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-sm font-semibold text-[#343833]">
                      Languages *
                    </span>
                    <span className="text-xs text-[#777c74]">
                      {languages.length}/5 languages
                    </span>
                  </div>

                  {languages.map((item, index) => (
                    <div
                      key={index}
                      className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px_44px]"
                    >
                      <select
                        name={`languages.${index}.language`}
                        value={item.language}
                        required
                        onChange={(event) =>
                          updateLanguage(index, {
                            language: event.target.value,
                          })
                        }
                        className={inputClass}
                      >
                        <option value="">Select language</option>
                        {languageOptions.map((language) => (
                          <option
                            key={language}
                            value={language}
                            disabled={languages.some(
                              (selected, selectedIndex) =>
                                selectedIndex !== index &&
                                selected.language === language,
                            )}
                          >
                            {language}
                          </option>
                        ))}
                      </select>

                      <select
                        name={`languages.${index}.proficiency`}
                        value={item.proficiency}
                        onChange={(event) =>
                          updateLanguage(index, {
                            proficiency: event.target.value,
                          })
                        }
                        className={inputClass}
                      >
                        <option value="Conversational">Conversational</option>
                        <option value="Fluent">Fluent</option>
                        <option value="Native">Native</option>
                      </select>

                      <button
                        type="button"
                        aria-label={`Remove ${item.language || "language"}`}
                        disabled={languages.length === 1}
                        onClick={() =>
                          setLanguages((current) => {
                            return current.filter(
                              (_, itemIndex) => itemIndex !== index,
                            );
                          })
                        }
                        className="flex h-12 cursor-pointer items-center justify-center rounded-xl border border-black/10 text-[#767b73] transition hover:bg-[#f4f6f2] hover:text-[#9a4d45] disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Icon icon="solar:trash-bin-trash-linear" width="18" />
                      </button>
                    </div>
                  ))}

                  <button
                    type="button"
                    onClick={addLanguage}
                    disabled={
                      languages.length >= 5 ||
                      languages.some((item) => !item.language)
                    }
                    className="inline-flex h-11 w-fit cursor-pointer items-center gap-2 rounded-xl border border-black/10 bg-white px-4 text-sm font-semibold transition hover:bg-[#f4f6f2] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Icon icon="solar:add-circle-linear" width="18" />
                    Add language
                  </button>
                  {fieldErrors.languages && (
                    <span className="text-xs font-medium text-[#a44c4c]">
                      {fieldErrors.languages}
                    </span>
                  )}
                </div>
              </div>
            </SectionCard>

            <SectionCard
              id="professional"
              title="Professional profile"
              description="Show clients what you do best and the value you bring."
            >
              <div className="grid gap-5">
                <label className={labelClass}>
                  Professional title *
                  <input
                    className={inputClass}
                    placeholder="Software Engineer"
                    {...register(
                      "professionalTitle",
                      clearOnChange("professionalTitle"),
                    )}
                  />
                  {fieldErrors.professionalTitle && (
                    <span className="text-xs font-medium text-[#a44c4c]">
                      {fieldErrors.professionalTitle}
                    </span>
                  )}
                </label>
                <label className={labelClass}>
                  Professional Description *
                  <textarea
                    placeholder="Write something about your profession"
                    rows={7}
                    {...register(
                      "professionalDescription",
                      clearOnChange("professionalDescription"),
                    )}
                    className="w-full resize-none rounded-xl border border-black/10 bg-white p-3.5 text-sm leading-6 outline-none focus:border-[#71936e] focus:ring-3 focus:ring-[#71936e]/10"
                  />
                  {fieldErrors.professionalDescription && (
                    <span className="text-xs font-medium text-[#a44c4c]">
                      {fieldErrors.professionalDescription}
                    </span>
                  )}
                </label>
                <div className="grid gap-5 sm:grid-cols-3">
                  <label className={labelClass}>
                    Hourly rate *
                    <span className="relative">
                      <span className="absolute inset-y-0 left-3.5 flex items-center text-[#777c74]">
                        $
                      </span>
                      <input
                        type="number"
                        min="5"
                        max="1000"
                        className={`${inputClass} px-8`}
                        {...register("hourlyRate", {
                          valueAsNumber: true,
                          ...clearOnChange("hourlyRate"),
                        })}
                      />
                      <span className="absolute inset-y-0 right-3.5 flex items-center text-xs text-[#777c74]">
                        / hour
                      </span>
                    </span>
                    {fieldErrors.hourlyRate && (
                      <span className="text-xs font-medium text-[#a44c4c]">
                        {fieldErrors.hourlyRate}
                      </span>
                    )}
                  </label>
                  <label className={labelClass}>
                    Availability status *
                    <select
                      className={inputClass}
                      {...register(
                        "availabilityStatus",
                        clearOnChange("availabilityStatus"),
                      )}
                    >
                      <option value="AVAILABLE">Available</option>
                      <option value="LIMITED">Limited availability</option>
                      <option value="UNAVAILABLE">Not available</option>
                    </select>
                    {fieldErrors.availabilityStatus && (
                      <span className="text-xs font-medium text-[#a44c4c]">
                        {fieldErrors.availabilityStatus}
                      </span>
                    )}
                  </label>
                  <label className={labelClass}>
                    Weekly availability *
                    <select
                      className={inputClass}
                      {...register(
                        "weeklyAvailability",
                        clearOnChange("weeklyAvailability"),
                      )}
                    >
                      <option>Less than 20 hours / week</option>
                      <option>20–30 hours / week</option>
                      <option>30+ hours / week</option>
                    </select>
                    {fieldErrors.weeklyAvailability && (
                      <span className="text-xs font-medium text-[#a44c4c]">
                        {fieldErrors.weeklyAvailability}
                      </span>
                    )}
                  </label>
                  <label className={labelClass}>
                    Experience level *
                    <select
                      className={inputClass}
                      {...register(
                        "experienceLevel",
                        clearOnChange("experienceLevel"),
                      )}
                    >
                      <option value="Entry">Entry</option>
                      <option value="Intermediate">Intermediate</option>
                      <option value="Expert">Expert</option>
                    </select>
                    {fieldErrors.experienceLevel && (
                      <span className="text-xs font-medium text-[#a44c4c]">
                        {fieldErrors.experienceLevel}
                      </span>
                    )}
                  </label>
                </div>
              </div>
            </SectionCard>

            <SectionCard
              id="skills"
              title="Skills and expertise"
              description="Add at least 3 of your strongest skills. You can include up to 15."
            >
              <p className="mb-3 text-sm font-semibold text-[#343833]">
                Skills and expertise *
              </p>
              <div className="flex flex-wrap gap-2">
                {skills.map((skill) => (
                  <span
                    key={skill}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#edf2eb] px-3 py-2 text-sm font-medium text-[#4f584d]"
                  >
                    {skill}
                    <button
                      type="button"
                      onClick={() => {
                        const updatedSkills = skills.filter(
                          (item) => item !== skill,
                        );
                        setSkills(updatedSkills);
                        if (updatedSkills.length < 3) {
                          setFieldErrors((current) => ({
                            ...current,
                            skills: SKILLS_MESSAGE,
                          }));
                        }
                      }}
                      aria-label={`Remove ${skill}`}
                      className="cursor-pointer text-[#858b83] hover:text-[#a44c4c]"
                    >
                      <Icon icon="solar:close-circle-linear" width="16" />
                    </button>
                  </span>
                ))}
              </div>
              <div className="mt-5 flex max-w-lg gap-2">
                <input
                  value={skillInput}
                  onChange={(event) => setSkillInput(event.target.value)}
                  maxLength={20}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addSkill();
                    }
                  }}
                  disabled={skills.length >= 15}
                  className={inputClass}
                  placeholder="Add a skill"
                />
                <button
                  type="button"
                  onClick={addSkill}
                  disabled={!skillInput.trim() || skills.length >= 15}
                  className="cursor-pointer rounded-xl border border-black/10 px-5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Add
                </button>
              </div>
              <p className="mt-2 text-xs text-[#858a82]">
                {skills.length} of 15 skills added · 20 characters maximum per
                skill
              </p>
              {fieldErrors.skills && (
                <p className="mt-2 text-xs font-medium text-[#a44c4c]">
                  {fieldErrors.skills}
                </p>
              )}
            </SectionCard>

            <SectionCard
              id="portfolio"
              title="Portfolio"
              description="Add at least 1 project that best represents your skills and results."
            >
              <p className="mb-3 text-sm font-semibold text-[#343833]">
                Portfolio projects *
              </p>
              <div className="grid gap-5 md:grid-cols-2 2xl:grid-cols-3">
                {portfolio.map((project) => (
                  <article
                    key={project.key}
                    className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-black/9 bg-white transition duration-200 hover:-translate-y-0.5 hover:border-black/14 hover:shadow hover:shadow-black/2"
                  >
                    <div
                      className="relative aspect-video overflow-hidden bg-[#e4ead8] bg-cover bg-center"
                      style={{
                        backgroundImage: `url(${JSON.stringify(project.coverUrl)})`,
                      }}
                    >
                      <div className="absolute inset-0 bg-linear-to-t from-black/28 via-transparent to-transparent opacity-70" />
                      <button
                        type="button"
                        onClick={() => {
                          const updatedPortfolio = portfolio.filter(
                            (item) => item.key !== project.key,
                          );
                          setPortfolio(updatedPortfolio);
                          if (
                            updatedPortfolio.length <
                            PROFILE_LIMITS.portfoliosMin
                          ) {
                            setFieldErrors((current) => ({
                              ...current,
                              portfolios: PORTFOLIOS_MIN_MESSAGE,
                            }));
                          }
                        }}
                        aria-label={`Remove ${project.title}`}
                        className="absolute top-3 right-3 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/65 bg-white/92 text-[#565d54] shadow-md transition hover:bg-white hover:text-[#a44c4c] focus-visible:opacity-100 group-hover:opacity-100 md:opacity-0"
                      >
                        <Icon icon="solar:trash-bin-trash-linear" width="17" />
                      </button>
                    </div>
                    <div className="flex flex-1 flex-col p-5">
                      <p className="text-[10px] font-semibold tracking-[0.12em] text-[#62805f] uppercase">
                        {project.category}
                      </p>
                      <h3 className="mt-2 line-clamp-2 text-base font-semibold tracking-[-0.015em] text-[#292d28]">
                        {project.title}
                      </h3>
                      <p className="mt-2 line-clamp-3 text-xs leading-5 text-[#777c74]">
                        {project.description}
                      </p>
                      <div className="mt-5 border-t border-black/7 pt-4">
                        {linkOrNull(project.liveUrl) ? (
                          <a
                            href={linkOrNull(project.liveUrl) ?? undefined}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#52784f] transition hover:text-[#365f34]"
                          >
                            View live project
                            <Icon
                              icon="solar:arrow-right-up-linear"
                              width="15"
                            />
                          </a>
                        ) : (
                          <span className="text-xs text-[#969b94]">
                            Portfolio case study
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
                <button
                  type="button"
                  onClick={() => setShowPortfolioForm(true)}
                  disabled={portfolio.length >= PROFILE_LIMITS.portfoliosMax}
                  className="flex min-h-72 cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-black/16 bg-[#fafbf9] p-6 text-center transition hover:border-[#8faa8c] hover:bg-[#f4f8f2] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#e7f1e4] text-[#52784f]">
                    <Icon icon="solar:add-circle-linear" width="24" />
                  </span>
                  <span className="mt-4 text-sm font-semibold">
                    Add portfolio project
                  </span>
                  <span className="mt-1.5 max-w-48 text-xs leading-5 text-[#858a82]">
                    Add a cover image, project details, and an optional live
                    link
                  </span>
                </button>
              </div>
              {fieldErrors.portfolios && (
                <p className="mt-3 text-xs font-medium text-[#a44c4c]">
                  {fieldErrors.portfolios}
                </p>
              )}
            </SectionCard>

            <div className="sticky bottom-4 z-20 flex items-center justify-between gap-4 rounded-2xl border border-black/9 bg-white/95 p-4 shadow-xl shadow-black/8 backdrop-blur">
              {saveError ? (
                <p role="alert" className="text-xs text-[#a44c4c]">
                  {saveError.message}
                  {saveError.reference && (
                    <span className="block text-[#93978f]">
                      Reference {saveError.reference}
                    </span>
                  )}
                </p>
              ) : (
                <p className="hidden text-xs text-[#777c74] sm:block">
                  Review your changes before saving.
                </p>
              )}
              <button
                type="submit"
                disabled={!canSave}
                className="ml-auto cursor-pointer rounded-xl bg-[#252724] px-6 py-3 text-sm font-semibold text-white hover:bg-[#3b3e39] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting ? "Saving..." : "Save profile"}
              </button>
            </div>
          </form>
        </div>
      </main>

      {showPortfolioForm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="portfolio-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#172018]/55 p-4 backdrop-blur-[2px]"
        >
          <form
            onSubmit={addPortfolio}
            className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl sm:p-8"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-semibold tracking-[0.12em] text-[#5d815a] uppercase">
                  Portfolio
                </p>
                <h2
                  id="portfolio-title"
                  className="mt-2 text-2xl font-semibold tracking-[-0.03em]"
                >
                  Add a project
                </h2>
              </div>
              <button
                type="button"
                onClick={closePortfolioForm}
                aria-label="Close"
                className="cursor-pointer"
              >
                <Icon icon="solar:close-circle-linear" width="24" />
              </button>
            </div>
            <div className="mt-6 grid gap-5">
              <label className={labelClass}>
                Project title *
                <input
                  name="title"
                  required
                  maxLength={PROFILE_LIMITS.portfolioTitle}
                  className={inputClass}
                  placeholder="e.g. Fintech mobile experience"
                />
              </label>
              <label className={labelClass}>
                Category *
                <input
                  name="category"
                  required
                  maxLength={PROFILE_LIMITS.portfolioCategory}
                  className={inputClass}
                  placeholder="e.g. Web application"
                />
              </label>
              <label className={labelClass}>
                Description *
                <textarea
                  name="description"
                  required
                  minLength={PROFILE_LIMITS.portfolioDescriptionMin}
                  maxLength={PROFILE_LIMITS.portfolioDescription}
                  rows={4}
                  className="resize-none rounded-xl border border-black/10 p-3.5 text-sm leading-6 outline-none focus:border-[#71936e]"
                  placeholder="What did you build, what was your role, and what changed?"
                />
              </label>
              <label className={labelClass}>
                <span>
                  Live link{" "}
                  <span className="font-normal text-[#8a8f87]">(optional)</span>
                </span>
                <span className="relative">
                  <Icon
                    icon="solar:link-linear"
                    width="18"
                    className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[#858a82]"
                  />
                  <input
                    name="live_url"
                    type="url"
                    maxLength={PROFILE_LIMITS.liveUrl}
                    className={`${inputClass} pl-10`}
                    placeholder="https://your-project.com"
                  />
                </span>
              </label>
              <label
                className={
                  coverImagePreview
                    ? "relative flex cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-black/15"
                    : "flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-black/15 bg-[#f8f9f6] px-4 py-6 text-sm font-semibold text-[#5e655d]"
                }
              >
                {coverImagePreview ? (
                  <>
                    <Image
                      src={coverImagePreview}
                      alt="Cover image preview"
                      width={480}
                      height={200}
                      className="h-40 w-full object-cover"
                    />
                    <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 bg-black/55 py-2 text-xs font-semibold text-white">
                      <Icon icon="solar:upload-linear" width="16" />
                      Change cover image
                    </span>
                  </>
                ) : (
                  <>
                    <Icon icon="solar:upload-linear" width="20" /> Upload cover
                    image *
                  </>
                )}
                <input
                  name="cover_image"
                  type="file"
                  accept={COVER_ACCEPT}
                  required
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    setCoverImagePreview((previous) => {
                      if (previous) URL.revokeObjectURL(previous);
                      return file ? URL.createObjectURL(file) : "";
                    });
                  }}
                />
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-3 border-t border-black/7 pt-5">
              <button
                type="button"
                onClick={closePortfolioForm}
                className="cursor-pointer rounded-xl border border-black/10 px-5 py-2.5 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="cursor-pointer rounded-xl bg-[#252724] px-5 py-2.5 text-sm font-semibold text-white"
              >
                Add project
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
