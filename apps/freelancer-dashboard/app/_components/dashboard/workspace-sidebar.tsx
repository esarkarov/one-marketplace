"use client";

import { Icon } from "@iconify/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { sidebarNavigation } from "./navigation";
import Image from "next/image";
import { useUser } from "@clerk/nextjs";
import { useState } from "react";
import { emptyJobFilters, JobFilters } from "../jobs/job-filter-popover";
import { useFreelancerProfile } from "../../hooks/use-freelancer-profile";
import {
  profileStrength,
  strengthInputFromProfile,
} from "@/lib/freelancer-profile";

export function WorkspaceSidebar() {
  const { user, isLoaded } = useUser();
  const [filters, setFilters] = useState<JobFilters>(emptyJobFilters);

  const { data: profileMetaData, isLoading: profileMetaDataLoading } =
    useFreelancerProfile(Boolean(user));

  const strength = profileStrength(
    strengthInputFromProfile(profileMetaData, {
      hasImage: Boolean(user?.hasImage),
      firstName: user?.firstName,
      lastName: user?.lastName,
    }),
  );

  const profileLoading = !isLoaded || profileMetaDataLoading;
  const pathname = usePathname();

  return (
    <aside className="grid min-w-0 gap-5 xl:sticky xl:top-24">
      {profileLoading ? (
        <section
          aria-label="Loading profile summary"
          aria-busy="true"
          className="rounded-2xl border border-black/8 bg-white p-5"
        >
          <div className="animate-pulse">
            <div className="flex items-center gap-3">
              <div className="h-12 w-12 shrink-0 rounded-full bg-[#dce3d9]" />
              <div className="flex-1">
                <div className="h-4 w-3/4 rounded-full bg-[#e1e5de]" />
                <div className="mt-2 h-3 w-1/2 rounded-full bg-[#e9ece6]" />
              </div>
            </div>
            <div className="mt-5 flex justify-between">
              <div className="h-3 w-24 rounded-full bg-[#e1e5de]" />
              <div className="h-3 w-8 rounded-full bg-[#dce3d9]" />
            </div>
            <div className="mt-2 h-1.5 rounded-full bg-[#e1e5de]" />
            <div className="mt-4 h-3 w-28 rounded-full bg-[#dce3d9]" />
          </div>
        </section>
      ) : (
        <section className="min-w-0 rounded-2xl border border-black/8 bg-white p-5">
          <div className="flex items-center gap-3">
            <Image
              src={user?.imageUrl ?? ""}
              alt={user?.fullName ?? ""}
              width={40}
              height={40}
              className="flex object-cover h-12 w-12 items-center justify-center rounded-full"
            />
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-1.5 truncate font-semibold">
                <span className="truncate">{user?.fullName}</span>
                {profileMetaData?.identityVerified && (
                  <Icon
                    icon="solar:verified-check-bold"
                    width="17"
                    className="shrink-0 text-[#5d895a]"
                  />
                )}
              </h2>
              <p className="truncate text-xs text-[#7b8078]">
                {profileMetaData?.professionalTitle}
              </p>
            </div>
          </div>
          <div className="mt-5 flex items-center justify-between text-xs">
            <span className="font-medium">Profile strength</span>
            <strong className="text-[#52784f]">{strength.percent}%</strong>
            {isLoaded && !profileMetaDataLoading && strength.percent < 100 && (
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
                    <span key={suggestion} className="block text-white/75">
                      • {suggestion}
                    </span>
                  ))}
                </span>
              </span>
            )}
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#e6e9e3]">
            <div
              className="h-full rounded-full bg-[#648b61]"
              style={{ width: `${strength.percent}%` }}
            />
          </div>
          <Link
            href="/my-profile"
            className="mt-4 inline-block text-xs font-semibold text-[#4e774b] hover:underline"
          >
            Preview your profile
          </Link>
        </section>
      )}

      <nav className="rounded-2xl border border-black/8 bg-white p-2 text-sm">
        {sidebarNavigation.map((item) => {
          const active = pathname === item.href.split("?")[0];
          return (
            <Link
              key={item.label}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-3 rounded-xl px-3 py-3 font-medium transition ${
                active
                  ? "bg-[#edf4ea] text-[#4e774b]"
                  : "text-[#686d65] hover:bg-black/3"
              }`}
            >
              <Icon
                icon={
                  active ? item.icon.replace("-linear", "-bold") : item.icon
                }
                width="19"
              />
              {item.label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
