"use client";

import React, { useEffect, useState } from "react";
import { AlertCircle, Briefcase, Clock, ExternalLink, Globe, Loader2, MapPin } from "lucide-react";
import toast from "react-hot-toast";
import { apiFetchMoreJobs } from "@/lib/api/api.service";
import type { AiJobSearchResult, NormalizedJobListing } from "@/types/resume";

interface JobSearchCardProps {
  data: AiJobSearchResult;
}

function safeApplyUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function JobSearchCard({ data }: JobSearchCardProps) {
  const [jobs, setJobs] = useState<NormalizedJobListing[]>(data.jobs);
  const [nextPageToken, setNextPageToken] = useState<string | null>(data.next_page_token);
  const [loadingMore, setLoadingMore] = useState(false);

  // Sync if a fresh result object replaces an earlier state
  useEffect(() => {
    setJobs(data.jobs);
    setNextPageToken(data.next_page_token);
  }, [data]);

  const handleShowMore = async () => {
    if (!nextPageToken || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await apiFetchMoreJobs({
        role: data.role,
        location: data.location,
        nextPageToken,
      });

      if (next.error && next.jobs.length === 0) {
        toast.error(next.message || "Could not load more jobs.");
        setNextPageToken(null);
        return;
      }

      // Append unique new jobs cleanly (title + company_name + location)
      setJobs((prev) => {
        const seen = new Set(
          prev.map((j) => `${j.title.toLowerCase()}::${j.company_name.toLowerCase()}::${j.location.toLowerCase()}`)
        );
        const appended = [...prev];
        for (const item of next.jobs) {
          const key = `${item.title.toLowerCase()}::${item.company_name.toLowerCase()}::${item.location.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            appended.push(item);
          }
        }
        return appended;
      });
      setNextPageToken(next.next_page_token);
    } catch {
      toast.error("Network error while loading more jobs. Please try again.");
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="mt-2.5 space-y-2.5 rounded-2xl border border-sky-200 bg-sky-50/40 p-3.5 text-xs text-slate-800 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-bold text-slate-900">
          <Briefcase className="h-4 w-4 text-sky-600" />
          <span>
            {data.role} · {data.location}
          </span>
        </div>
        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 border border-slate-200">
          {jobs.length} live opening{jobs.length === 1 ? "" : "s"}
        </span>
      </div>

      {jobs.length === 0 ? (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11.5px] text-amber-900">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{data.message}</span>
        </div>
      ) : (
        <ol className="space-y-2">
          {jobs.map((job, idx) => {
            const href = safeApplyUrl(job.apply_link);
            if (!href) return null;
            return (
              <li
                key={`${job.title}-${job.company_name}-${idx}`}
                className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="font-semibold text-[13px] text-slate-900">
                    {idx + 1}. {job.title}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                    <span className="font-medium text-slate-800">{job.company_name}</span>
                    <span className="inline-flex items-center gap-0.5">
                      <MapPin className="h-3 w-3 text-slate-400" />
                      {job.location}
                    </span>
                    {job.posted_at && (
                      <span className="inline-flex items-center gap-0.5 text-slate-500">
                        <Clock className="h-3 w-3 text-slate-400" />
                        {job.posted_at}
                      </span>
                    )}
                    {job.source && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.2 text-[10px] font-medium text-slate-600">
                        {job.source}
                      </span>
                    )}
                  </div>
                </div>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center justify-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-sky-700"
                >
                  <span>Apply</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </li>
            );
          })}
        </ol>
      )}

      {/* Live job-board search links across LinkedIn and all major portals */}
      {data.portal_links && data.portal_links.length > 0 && (
        <div className="space-y-1.5 border-t border-sky-200/70 pt-2">
          <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-700">
            <Globe className="h-3.5 w-3.5 text-sky-600" />
            <span>Live Postings Across LinkedIn &amp; Job Portals:</span>
          </div>
          <ul className="space-y-1 pl-1">
            {data.portal_links.map((portal) => {
              const href = safeApplyUrl(portal.url);
              if (!href) return null;
              return (
                <li key={portal.portal}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-sky-700 hover:text-sky-900 hover:underline"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    <span>{portal.label}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Hide Show more jobs when there is no next page */}
      {nextPageToken && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => void handleShowMore()}
            disabled={loadingMore}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-700 transition hover:bg-sky-50 disabled:opacity-60"
          >
            {loadingMore ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading more jobs...
              </>
            ) : (
              "Show more jobs"
            )}
          </button>
        </div>
      )}
    </div>
  );
}
