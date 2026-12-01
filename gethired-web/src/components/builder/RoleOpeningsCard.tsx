"use client";

import React from "react";
import { Briefcase, ExternalLink, MapPin, Sparkles } from "lucide-react";
import type { AiJobSuggestions } from "@/types/resume";

interface RoleOpeningsCardProps {
  data: AiJobSuggestions;
  disabled?: boolean;
  onTailorForRole?: (roleTitle: string) => void;
}

function safeExternalUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function RoleOpeningsCard({ data, disabled, onTailorForRole }: RoleOpeningsCardProps) {
  return (
    <div className="mt-2.5 space-y-3 rounded-2xl border border-sky-200 bg-sky-50/40 p-3.5 text-xs text-slate-800 shadow-2xs">
      {/* Header summary */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-bold text-slate-900">
          <Briefcase className="h-4 w-4 text-sky-600" />
          <span>Suggested Roles &amp; Job Openings</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="rounded-full bg-white px-2 py-0.5 font-semibold text-slate-700 border border-slate-200">
            {data.resumeSource === "uploaded" && data.uploadedFileName
              ? `Uploaded: ${data.uploadedFileName}`
              : data.resumeSource === "uploaded"
                ? "Uploaded Resume"
                : "Resume Profile"}
          </span>
          <span className="rounded-full bg-sky-100 px-2 py-0.5 font-semibold capitalize text-sky-800">
            {data.experienceLevel}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 font-medium text-slate-600 border border-slate-200">
            <MapPin className="h-3 w-3 text-slate-400" />
            {data.detectedLocation}
          </span>
        </div>
      </div>

      {/* Role suggestions */}
      {data.suggestedRoles.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Best-Fit Roles ({data.suggestedRoles.length})
          </div>
          {data.suggestedRoles.map((role) => (
            <div
              key={role.roleTitle}
              className="rounded-xl border border-slate-200 bg-white p-3 space-y-2 shadow-2xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-900 text-[13px]">{role.roleTitle}</span>
                <div className="flex items-center gap-1.5">
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                    {role.matchScore}% match
                  </span>
                  {onTailorForRole && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onTailorForRole(role.roleTitle)}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                    >
                      <Sparkles className="h-3 w-3" />
                      Tailor
                    </button>
                  )}
                </div>
              </div>

              <p className="text-[11.5px] leading-relaxed text-slate-600">{role.reason}</p>

              {role.matchedSkills.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {role.matchedSkills.slice(0, 6).map((sk) => (
                    <span
                      key={sk}
                      className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-800 border border-emerald-200/70"
                    >
                      ✓ {sk}
                    </span>
                  ))}
                  {role.skillsToStrengthen.slice(0, 3).map((sk) => (
                    <span
                      key={sk}
                      className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 border border-amber-200/70"
                      title="Good growth keyword to learn if applying to this role"
                    >
                      + {sk}
                    </span>
                  ))}
                </div>
              )}

              {role.portalLinks.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {role.portalLinks.map((portal) => {
                    const href = safeExternalUrl(portal.url);
                    if (!href) return null;
                    return (
                      <a
                        key={`${role.roleTitle}-${portal.portal}`}
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0 text-sky-600" />
                        <span>{portal.label}</span>
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Live job openings from public job APIs */}
      {data.liveOpenings.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Live Job Openings ({data.liveOpenings.length})
          </div>
          <div className="grid gap-2">
            {data.liveOpenings.map((job) => {
              const href = safeExternalUrl(job.url);
              if (!href) return null;
              return (
                <div
                  key={job.id}
                  className="flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-white p-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="truncate font-semibold text-slate-900">{job.title}</div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                      <span className="font-medium text-slate-800">{job.company}</span>
                      <span>·</span>
                      <span>{job.location}</span>
                      {job.salary && (
                        <>
                          <span>·</span>
                          <span className="font-medium text-emerald-700">{job.salary}</span>
                        </>
                      )}
                      <span className="rounded bg-slate-100 px-1.5 py-0.2 text-[10px] font-medium text-slate-600">
                        {job.source}
                      </span>
                    </div>
                  </div>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center justify-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-sky-700"
                  >
                    <span>View Opening</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <p className="text-[10.5px] leading-relaxed text-slate-500">{data.disclaimer}</p>
    </div>
  );
}
