import { env } from "@/config/env";

// Shared job listing shape used by every job source (SerpApi today, Adzuna/others later)
export interface NormalizedJobListing {
  title: string;
  company_name: string;
  location: string;
  posted_at: string | null;
  apply_link: string;
}

export type JobSearchErrorCode =
  | "MISSING_API_KEY"
  | "INVALID_API_KEY"
  | "RATE_LIMIT_REACHED"
  | "NETWORK_ERROR"
  | "NO_RESULTS";

export interface JobSourceResult {
  jobs: NormalizedJobListing[];
  next_page_token: string | null;
  error?: JobSearchErrorCode;
  message?: string;
}

export interface JobSearchResponse {
  role: string;
  location: string;
  jobs: NormalizedJobListing[];
  next_page_token: string | null;
  cached: boolean;
  error?: JobSearchErrorCode;
  message: string;
}

// 1-hour cache (in milliseconds) to save monthly SerpApi searches
const JOB_CACHE_TTL_MS = 60 * 60 * 1000;
const jobSearchCache = new Map<string, { expiresAt: number; value: JobSearchResponse }>();

export function clearJobSearchCache(): void {
  jobSearchCache.clear();
}

// Map "anywhere" cleanly to "India" as requested
export function normalizeJobLocation(rawLocation: string): string {
  const clean = rawLocation.trim();
  if (/^(?:anywhere|any\s*where|any\s*city|any\s*location)$/i.test(clean)) {
    return "India";
  }
  return clean;
}

function sanitizeHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

// Merge jobs from one or more sources into one list and remove duplicates
// Duplicates match on the same title + company_name + location
export function mergeJobSources(
  sourceLists: NormalizedJobListing[][],
  maxJobs = 10
): NormalizedJobListing[] {
  const merged: NormalizedJobListing[] = [];
  const seen = new Set<string>();

  for (const list of sourceLists) {
    for (const job of list) {
      const title = job.title.trim();
      const company = job.company_name.trim();
      const location = job.location.trim();
      if (!title || !company || !job.apply_link) continue;

      const dedupeKey = `${title.toLowerCase()}::${company.toLowerCase()}::${location.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      merged.push({
        title,
        company_name: company,
        location,
        posted_at: job.posted_at ? String(job.posted_at).trim() : null,
        apply_link: job.apply_link,
      });

      if (merged.length >= maxJobs) {
        return merged;
      }
    }
  }

  return merged;
}

// Source 1: SerpApi Google Jobs engine
export async function fetchSerpApiGoogleJobs(
  role: string,
  location: string,
  nextPageToken?: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<JobSourceResult> {
  const apiKey = process.env.SERPAPI_API_KEY?.trim() || env.serpapiApiKey;
  if (!apiKey) {
    return {
      jobs: [],
      next_page_token: null,
      error: "MISSING_API_KEY",
      message: "SerpApi API key is missing. Add SERPAPI_API_KEY to gethired-api/.env to fetch live job openings.",
    };
  }

  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google_jobs");
  url.searchParams.set("q", `${role} jobs in ${location}`);
  url.searchParams.set("hl", "en");
  url.searchParams.set("api_key", apiKey);
  if (nextPageToken?.trim()) {
    url.searchParams.set("next_page_token", nextPageToken.trim());
  }

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return {
      jobs: [],
      next_page_token: null,
      error: "NETWORK_ERROR",
      message: "Network error while contacting the job search service. Please try again in a moment.",
    };
  }

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  const apiErrorMsg = typeof data?.error === "string" ? data.error : "";

  if (res.status === 401 || res.status === 403 || /invalid\s+api\s+key/i.test(apiErrorMsg)) {
    return {
      jobs: [],
      next_page_token: null,
      error: "INVALID_API_KEY",
      message: "The configured SERPAPI_API_KEY is invalid. Please check your SerpApi key in gethired-api/.env.",
    };
  }

  if (
    res.status === 429 ||
    /run out of searches|limit|quota|too many requests/i.test(apiErrorMsg)
  ) {
    return {
      jobs: [],
      next_page_token: null,
      error: "RATE_LIMIT_REACHED",
      message: "Monthly or rate limit for job searches has been reached on SerpApi. Please try again later.",
    };
  }

  if (!res.ok) {
    return {
      jobs: [],
      next_page_token: null,
      error: "NETWORK_ERROR",
      message: apiErrorMsg || "Unable to fetch jobs right now. Please try again later.",
    };
  }

  if (/hasn't returned any results|no results/i.test(apiErrorMsg)) {
    return {
      jobs: [],
      next_page_token: null,
      error: "NO_RESULTS",
      message: `No job openings were found for "${role}" in "${location}".`,
    };
  }

  const rawList = Array.isArray(data?.jobs_results) ? data.jobs_results : [];
  const formatted: NormalizedJobListing[] = [];

  for (const item of rawList) {
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    const companyName = typeof item?.company_name === "string" ? item.company_name.trim() : "";
    const jobLocation = typeof item?.location === "string" && item.location.trim() ? item.location.trim() : location;

    const postedAtRaw = item?.detected_extensions?.posted_at ?? item?.posted_at ?? null;
    const postedAt = typeof postedAtRaw === "string" && postedAtRaw.trim() ? postedAtRaw.trim() : null;

    // Take the first apply link in apply_options; fall back to share_link
    const firstApplyOption =
      Array.isArray(item?.apply_options) && item.apply_options.length > 0
        ? item.apply_options.find((opt: any) => sanitizeHttpUrl(opt?.link))
        : null;
    const applyLink = sanitizeHttpUrl(firstApplyOption?.link) || sanitizeHttpUrl(item?.share_link);

    if (!title || !companyName || !applyLink) continue;

    formatted.push({
      title,
      company_name: companyName,
      location: jobLocation,
      posted_at: postedAt,
      apply_link: applyLink,
    });
  }

  const nextToken =
    typeof data?.serpapi_pagination?.next_page_token === "string" && data.serpapi_pagination.next_page_token.trim()
      ? data.serpapi_pagination.next_page_token.trim()
      : null;

  return {
    jobs: formatted,
    next_page_token: nextToken,
  };
}

// Future sources (e.g. fetchAdzunaJobs(role, location)) can return JobSourceResult
// and be added directly to sourceCalls inside searchJobs below.

// Main entry point used by both the AI agent tool (search_jobs) and GET /jobs
export async function searchJobs(
  role: string,
  location: string,
  nextPageToken?: string | null,
  options?: { fetchImpl?: typeof fetch; bypassCache?: boolean }
): Promise<JobSearchResponse> {
  const cleanRole = role.trim();
  const cleanLocation = normalizeJobLocation(location);
  const cleanToken = nextPageToken?.trim() || "";

  if (!cleanRole || !cleanLocation) {
    return {
      role: cleanRole,
      location: cleanLocation,
      jobs: [],
      next_page_token: null,
      cached: false,
      error: "NO_RESULTS",
      message: "Please provide both a job role and a city/location to search.",
    };
  }

  const cacheKey = `${cleanRole.toLowerCase()}::${cleanLocation.toLowerCase()}::${cleanToken}`;
  const now = Date.now();
  if (!options?.bypassCache) {
    const hit = jobSearchCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return { ...hit.value, cached: true };
    }
  }

  const serpResult = await fetchSerpApiGoogleJobs(
    cleanRole,
    cleanLocation,
    cleanToken || null,
    options?.fetchImpl
  );

  // If SerpApi returned an error (and no jobs), never cache the failure
  if (serpResult.error && serpResult.jobs.length === 0) {
    return {
      role: cleanRole,
      location: cleanLocation,
      jobs: [],
      next_page_token: null,
      cached: false,
      error: serpResult.error,
      message: serpResult.message || `No jobs found for "${cleanRole}" in "${cleanLocation}".`,
    };
  }

  // Merge results from all active job sources and keep up to 10 unique jobs
  const mergedJobs = mergeJobSources([serpResult.jobs], 10);

  if (mergedJobs.length === 0) {
    return {
      role: cleanRole,
      location: cleanLocation,
      jobs: [],
      next_page_token: null,
      cached: false,
      error: "NO_RESULTS",
      message: `No job openings found for "${cleanRole}" in "${cleanLocation}". Try another city or broader role title.`,
    };
  }

  const result: JobSearchResponse = {
    role: cleanRole,
    location: cleanLocation,
    jobs: mergedJobs,
    next_page_token: serpResult.next_page_token,
    cached: false,
    message: `Found ${mergedJobs.length} job opening${mergedJobs.length === 1 ? "" : "s"} for "${cleanRole}" in "${cleanLocation}".`,
  };

  jobSearchCache.set(cacheKey, {
    expiresAt: now + JOB_CACHE_TTL_MS,
    value: result,
  });

  return result;
}
