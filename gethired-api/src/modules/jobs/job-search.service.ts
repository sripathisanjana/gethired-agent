import { env } from "@/config/env";

// Shared job listing shape used by every job source (SerpApi, Remotive, Arbeitnow, Himalayas, Adzuna later, etc.)
export interface NormalizedJobListing {
  title: string;
  company_name: string;
  location: string;
  posted_at: string | null;
  apply_link: string;
  source?: string;
}

export interface LiveJobPortalLink {
  portal: "linkedin" | "indeed" | "naukri" | "glassdoor" | "foundit" | "wellfound" | "internshala";
  label: string;
  url: string;
}

export type JobSearchErrorCode =
  | "MISSING_API_KEY"
  | "INVALID_API_KEY"
  | "RATE_LIMIT_REACHED"
  | "NETWORK_ERROR"
  | "NO_RESULTS"
  | "LOCATION_NOT_SUPPORTED";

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
  portal_links?: LiveJobPortalLink[];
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

// Strict India location match (keeps US/global companies hiring in India; excludes foreign postings)
export const INDIA_LOCATION_PATTERN =
  /\b(india|pan[\s-]?india|delhi\s*ncr|ncr|telangana|karnataka|maharashtra|tamil\s*nadu|kerala|gujarat|haryana|uttar\s*pradesh|west\s*bengal|rajasthan|andhra\s*pradesh|madhya\s*pradesh|punjab|odisha|orissa|bihar|jharkhand|assam|goa|chandigarh|puducherry|pondicherry|uttarakhand|himachal\s*pradesh|chhattisgarh|bengaluru|bangalore|hyderabad|pune|mumbai|navi\s*mumbai|thane|chennai|delhi|new\s*delhi|noida|greater\s*noida|gurgaon|gurugram|faridabad|ghaziabad|kolkata|ahmedabad|gandhinagar|jaipur|kochi|cochin|thiruvananthapuram|trivandrum|kozhikode|indore|coimbatore|bhubaneswar|nagpur|vadodara|surat|lucknow|mohali|visakhapatnam|vizag|vijayawada|mysuru|mysore|mangaluru|mangalore|nashik|aurangabad|madurai|tiruchirappalli|trichy|salem|bhopal|patna|ranchi|guwahati|dehradun|kanpur|varanasi|ludhiana)\b/i;

export const NON_INDIA_LOCATION_PATTERN =
  /(?:\b(?:united\s*states(?:\s+of\s+america)?|u\.s\.a\.?|u\.s\.|usa|us\s+only|us\s+remote|remote\s*[-–(/]?\s*us\b|the\s+us\b|america|north\s*america|latam|emea|united\s+kingdom|\buk\b|england|scotland|wales|london|manchester|birmingham|edinburgh|ireland|dublin|canada|toronto|vancouver|montreal|ottawa|calgary|germany|berlin|munich|hamburg|frankfurt|france|paris|netherlands|amsterdam|spain|madrid|barcelona|italy|milan|rome|poland|warsaw|krakow|portugal|lisbon|switzerland|zurich|sweden|stockholm|norway|denmark|finland|europe|\beu\b|australia|sydney|melbourne|brisbane|new\s*zealand|auckland|singapore|japan|tokyo|south\s*korea|seoul|china|beijing|shanghai|hong\s*kong|taiwan|dubai|\buae\b|abu\s*dhabi|saudi\s*arabia|riyadh|qatar|doha|israel|tel\s*aviv|mexico|brazil|sao\s*paulo|argentina|pakistan|hyderabad,\s*(?:pk|pakistan|sindh)|san\s*francisco|new\s*york|nyc|seattle|austin|boston|chicago|los\s*angeles|san\s*jose|mountain\s*view|palo\s*alto|menlo\s*park|redmond|sunnyvale|cupertino|santa\s*clara|atlanta|dallas|houston|denver|san\s*diego|miami|phoenix|portland|washington,?\s*d\.?c\.?|california|texas|massachusetts|illinois|florida|new\s*jersey|virginia|pennsylvania|colorado|north\s*carolina|arizona|ohio|michigan|oregon|minnesota|indiana|indianapolis)\b|,\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|UK|DE|CA|AU|SG)\b)/i;

// Map "anywhere" cleanly to "India" as requested; also treat bare "remote" as "Remote, India"
export function normalizeJobLocation(rawLocation: string): string {
  const clean = rawLocation.trim();
  if (/^(?:anywhere|any\s*where|any\s*city|any\s*location|pan[\s-]*india|all\s*of?\s*india)$/i.test(clean)) {
    return "India";
  }
  if (/^(?:remote|work\s*from\s*home|wfh)$/i.test(clean)) {
    return "Remote, India";
  }
  return clean;
}

export function isJobLocationInIndia(rawLocation?: string | null): boolean {
  const loc = (rawLocation || "").trim();
  if (!loc) return false;
  if (/\b(?:excluding|except|outside|not\s+in)\s+india\b/i.test(loc)) {
    return false;
  }
  if (!INDIA_LOCATION_PATTERN.test(loc)) {
    return false;
  }
  const hasForeignQualifier = NON_INDIA_LOCATION_PATTERN.test(loc) || /\bUS\b/.test(loc);
  const explicitlySaysIndia = /\bindia\b/i.test(loc);
  if (hasForeignQualifier && !explicitlySaysIndia) {
    return false;
  }
  return true;
}

export function validateIndiaRequestedLocation(rawLocation: string): {
  valid: boolean;
  normalizedLocation: string;
  message?: string;
} {
  const normalizedLocation = normalizeJobLocation(rawLocation);
  if (!normalizedLocation) {
    return {
      valid: false,
      normalizedLocation: "",
      message: "Please provide a city in India (or say \"anywhere\" for all of India).",
    };
  }
  const hasForeignTerm = NON_INDIA_LOCATION_PATTERN.test(normalizedLocation) || /\bU\.?S\.?A?\b/.test(normalizedLocation);
  const hasIndiaTerm = INDIA_LOCATION_PATTERN.test(normalizedLocation);
  if (hasForeignTerm && !hasIndiaTerm) {
    return {
      valid: false,
      normalizedLocation,
      message:
        "I only provide job openings located in India (including India offices of US and global companies). US and other non-India locations are not supported. Which Indian city should I search in (or say \"anywhere\" for all of India)?",
    };
  }
  return { valid: true, normalizedLocation };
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

// Build live clickable search links across LinkedIn and all major India job portals with active/recent filters
export function buildLivePortalLinks(role: string, location: string): LiveJobPortalLink[] {
  const cleanRole = role.trim() || "Software Engineer";
  const rawLoc = normalizeJobLocation(location) || "India";
  const validated = validateIndiaRequestedLocation(rawLoc);
  const cleanLoc = validated.valid ? validated.normalizedLocation : "India";
  const scopedIndiaLoc = /\bindia\b/i.test(cleanLoc) ? cleanLoc : `${cleanLoc}, India`;
  const citySlug = cleanLoc
    .split(",")[0]
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const roleSlug = cleanRole
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const links: LiveJobPortalLink[] = [];

  // 1. LinkedIn Jobs (India-scoped, f_TPR=r2592000 active postings from past 30 days)
  const linkedInUrl = new URL("https://www.linkedin.com/jobs/search/");
  linkedInUrl.searchParams.set("keywords", cleanRole);
  linkedInUrl.searchParams.set("location", scopedIndiaLoc);
  linkedInUrl.searchParams.set("f_TPR", "r2592000");
  links.push({
    portal: "linkedin",
    label: `LinkedIn Live Jobs (${cleanRole} · ${scopedIndiaLoc})`,
    url: linkedInUrl.toString(),
  });

  // 2. Indeed India (fromage=14 active listings posted within 14 days)
  const indeedUrl = new URL("https://in.indeed.com/jobs");
  indeedUrl.searchParams.set("q", cleanRole);
  indeedUrl.searchParams.set("l", scopedIndiaLoc);
  indeedUrl.searchParams.set("fromage", "14");
  links.push({
    portal: "indeed",
    label: `Indeed India Live Jobs (${cleanRole})`,
    url: indeedUrl.toString(),
  });

  // 3. Naukri (jobAge=30 filters to live recent postings in India)
  const naukriUrl = new URL(
    citySlug && citySlug !== "india" && citySlug !== "remote"
      ? `https://www.naukri.com/${roleSlug}-jobs-in-${citySlug}`
      : `https://www.naukri.com/${roleSlug}-jobs`
  );
  naukriUrl.searchParams.set("jobAge", "30");
  links.push({
    portal: "naukri",
    label: `Naukri Live Jobs (${cleanRole})`,
    url: naukriUrl.toString(),
  });

  // 4. Foundit India & Glassdoor India
  const founditUrl = new URL("https://www.foundit.in/srp/results");
  founditUrl.searchParams.set("query", cleanRole);
  founditUrl.searchParams.set("locations", scopedIndiaLoc);
  links.push({
    portal: "foundit",
    label: `Foundit India Live Jobs (${cleanRole})`,
    url: founditUrl.toString(),
  });

  const glassdoorUrl = new URL("https://www.glassdoor.co.in/Job/jobs.htm");
  glassdoorUrl.searchParams.set("sc.keyword", cleanRole);
  glassdoorUrl.searchParams.set("locKeyword", scopedIndiaLoc);
  links.push({
    portal: "glassdoor",
    label: `Glassdoor India Live Jobs (${cleanRole})`,
    url: glassdoorUrl.toString(),
  });

  // 5. Wellfound India / Internshala
  if (/intern|fresher|trainee/i.test(cleanRole)) {
    const internUrl = new URL(`https://internshala.com/internships/${roleSlug.replace(/-intern.*/, "")}-internship/`);
    links.push({
      portal: "internshala",
      label: `Internshala Live (${cleanRole})`,
      url: internUrl.toString(),
    });
  } else {
    links.push({
      portal: "wellfound",
      label: `Wellfound India Startups (${cleanRole})`,
      url: `https://wellfound.com/role/l/${roleSlug}/india`,
    });
  }

  return links;
}

const EXPIRED_PAGE_PATTERN =
  /\b(this job has expired|job has expired|job posting has closed|no longer accepting applications|this job is no longer available|this position has been filled|position is no longer open|job you are looking for is no longer available|this listing has expired|this job is closed)\b/i;

// Fast URL check to discard expired or 404/410 job listings before showing them in chat
export async function isJobPostingLive(
  applyLink: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  try {
    const res = await fetchImpl(applyLink, {
      method: "GET",
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; GetHiredJobCheck/1.0)" },
      signal: AbortSignal.timeout(2500),
    });

    if (res.status === 404 || res.status === 410 || res.status >= 500) {
      return false;
    }

    const finalUrl = (res.url || "").toLowerCase();
    if (/\/(?:404|expired|job-closed|not-found)\b/i.test(finalUrl)) {
      return false;
    }

    // Major job portals often return 403/405/999 to automated requests even when live; treat those as reachable
    if (!res.ok) {
      return true;
    }

    const contentType = res.headers.get("content-type") || "";
    if (/text\/html|text\/plain/i.test(contentType)) {
      const text = (await res.text().catch(() => "")).slice(0, 12000);
      if (EXPIRED_PAGE_PATTERN.test(text)) {
        return false;
      }
    }
    return true;
  } catch {
    // Do not wrongly hide a posting if just a local proxy/TLS hiccup occurred unless HTTP returned 404/expired
    return true;
  }
}

export async function filterLiveVerifiedJobs(
  jobs: NormalizedJobListing[],
  fetchImpl: typeof fetch = fetch,
  limit = 10
): Promise<NormalizedJobListing[]> {
  const checked = await Promise.all(
    jobs.slice(0, Math.max(limit + 4, 14)).map(async (job) => {
      const live = await isJobPostingLive(job.apply_link, fetchImpl);
      return live ? job : null;
    })
  );
  return checked.filter(Boolean).slice(0, limit) as NormalizedJobListing[];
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
        ...(job.source ? { source: job.source } : {}),
      });

      if (merged.length >= maxJobs) {
        return merged;
      }
    }
  }

  return merged;
}

function isPostingTooOld(postedAt?: string | null): boolean {
  if (!postedAt) return false;
  if (/\byears?\s+ago\b|\bmonths?\s+ago\b/i.test(postedAt)) return true;
  if (/^\d{4}-\d{2}-\d{2}/.test(postedAt)) {
    const parsed = new Date(postedAt);
    if (!Number.isNaN(parsed.getTime())) {
      const ageDays = (Date.now() - parsed.getTime()) / (1000 * 60 * 60 * 24);
      if (ageDays > 45) return true;
    }
  }
  return false;
}

// Source 1: SerpApi Google Jobs engine (aggregates live postings from LinkedIn, Indeed, Naukri, Glassdoor, etc.)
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
      message: "SerpApi API key is missing. Add SERPAPI_API_KEY to gethired-api/.env to search Google Jobs directly.",
    };
  }

  const qLoc = /\bindia\b/i.test(location) ? location : `${location}, India`;
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google_jobs");
  url.searchParams.set("q", `${role} jobs in ${qLoc}`);
  url.searchParams.set("gl", "in");
  url.searchParams.set("hl", "en");
  url.searchParams.set("chips", "date_posted:month");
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
    if (isPostingTooOld(postedAt)) continue;

    // Take the first apply link in apply_options; fall back to share_link
    const firstApplyOption =
      Array.isArray(item?.apply_options) && item.apply_options.length > 0
        ? item.apply_options.find((opt: any) => sanitizeHttpUrl(opt?.link))
        : null;
    const applyLink = sanitizeHttpUrl(firstApplyOption?.link) || sanitizeHttpUrl(item?.share_link);

    if (!title || !companyName || !applyLink) continue;
    // Keep only jobs physically located in India (including US-based companies hiring in India)
    if (!isJobLocationInIndia(jobLocation)) continue;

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

// Source 2: Free public live job boards (Remotive, Himalayas, Arbeitnow, The Muse, Jobicy)
export async function fetchPublicLiveBoardJobs(
  role: string,
  location: string,
  fetchImpl: typeof fetch = fetch
): Promise<NormalizedJobListing[]> {
  const cleanRole = role.trim();
  const normalizedRoleQuery = cleanRole.replace(/[-/]+/g, " ").replace(/\s+/g, " ").trim();
  const baseTokens = normalizedRoleQuery
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !["in", "for", "and", "the", "jobs", "openings"].includes(t));
  const roleTokens = Array.from(
    new Set([
      ...baseTokens,
      ...(normalizedRoleQuery.toLowerCase().includes("full stack") ? ["fullstack", "full-stack"] : []),
      ...(normalizedRoleQuery.toLowerCase().includes("front end") ? ["frontend", "front-end"] : []),
      ...(normalizedRoleQuery.toLowerCase().includes("back end") ? ["backend", "back-end"] : []),
    ])
  );
  const specificTokens = roleTokens.filter((t) => !["developer", "engineer", "software"].includes(t));
  const locLower = location.trim().toLowerCase();
  const cityToken = locLower.split(",")[0]?.trim() || "";

  const tryJson = async (url: string) => {
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": "GetHiredStudio/1.0" },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  };

  const searchKeyword = specificTokens.slice(0, 2).join(" ") || normalizedRoleQuery;

  const remotiveUrl = new URL("https://remotive.com/api/remote-jobs");
  remotiveUrl.searchParams.set("search", searchKeyword);
  remotiveUrl.searchParams.set("limit", "15");

  const himalayasUrl = new URL("https://himalayas.app/jobs/api/search");
  himalayasUrl.searchParams.set("keyword", searchKeyword);
  himalayasUrl.searchParams.set("limit", "15");

  const museUrl = new URL("https://www.themuse.com/api/public/jobs");
  museUrl.searchParams.set("page", "1");

  const jobicyUrl = new URL("https://jobicy.com/api/v2/remote-jobs");
  jobicyUrl.searchParams.set("count", "15");
  if (specificTokens[0]) jobicyUrl.searchParams.set("tag", specificTokens[0]);

  const arbeitnowUrl = "https://www.arbeitnow.com/api/job-board-api";

  const [remotiveJson, himalayasJson, arbeitnowJson, museJson, jobicyJson] = await Promise.all([
    tryJson(remotiveUrl.toString()),
    tryJson(himalayasUrl.toString()),
    tryJson(arbeitnowUrl),
    tryJson(museUrl.toString()),
    tryJson(jobicyUrl.toString()),
  ]);

  const candidates: NormalizedJobListing[] = [];

  for (const j of Array.isArray(remotiveJson?.jobs) ? remotiveJson.jobs : []) {
    const link = sanitizeHttpUrl(j?.url);
    const posted = typeof j?.publication_date === "string" ? j.publication_date.slice(0, 10) : null;
    if (!link || !j?.title || !j?.company_name || isPostingTooOld(posted)) continue;
    candidates.push({
      title: String(j.title).trim(),
      company_name: String(j.company_name).trim(),
      location: String(j.candidate_required_location || "Remote (Worldwide)").trim(),
      posted_at: posted,
      apply_link: link,
      source: "Remotive",
    });
  }

  for (const j of Array.isArray(himalayasJson?.jobs) ? himalayasJson.jobs : []) {
    const link = sanitizeHttpUrl(j?.applicationLink || j?.guid);
    const company = typeof j?.companyName === "string" ? j.companyName : j?.company?.name;
    const posted = typeof j?.pubDate === "number" ? new Date(j.pubDate * 1000).toISOString().slice(0, 10) : null;
    if (!link || !j?.title || !company || isPostingTooOld(posted)) continue;
    const restrictions = Array.isArray(j?.locationRestrictions) ? j.locationRestrictions.map(String) : [];
    candidates.push({
      title: String(j.title).trim(),
      company_name: String(company).trim(),
      location: restrictions.length > 0 ? restrictions.slice(0, 2).join(", ") : "Remote",
      posted_at: posted,
      apply_link: link,
      source: "Himalayas",
    });
  }

  for (const j of Array.isArray(arbeitnowJson?.data) ? arbeitnowJson.data.slice(0, 80) : []) {
    const link = sanitizeHttpUrl(j?.url);
    const posted = typeof j?.created_at === "number" ? new Date(j.created_at * 1000).toISOString().slice(0, 10) : null;
    if (!link || !j?.title || !j?.company_name || isPostingTooOld(posted)) continue;
    candidates.push({
      title: String(j.title).trim(),
      company_name: String(j.company_name).trim(),
      location: String(j.location || (j.remote ? "Remote" : "On-site")).trim(),
      posted_at: posted,
      apply_link: link,
      source: "Arbeitnow",
    });
  }

  for (const j of Array.isArray(museJson?.results) ? museJson.results.slice(0, 40) : []) {
    const link = sanitizeHttpUrl(j?.refs?.landing_page);
    const company = j?.company?.name;
    const posted = typeof j?.publication_date === "string" ? j.publication_date.slice(0, 10) : null;
    if (!link || !j?.name || !company || isPostingTooOld(posted)) continue;
    const locName = Array.isArray(j?.locations) && j.locations[0]?.name ? String(j.locations[0].name) : "Flexible / Remote";
    candidates.push({
      title: String(j.name).trim(),
      company_name: String(company).trim(),
      location: locName,
      posted_at: posted,
      apply_link: link,
      source: "The Muse",
    });
  }

  for (const j of Array.isArray(jobicyJson?.jobs) ? jobicyJson.jobs.slice(0, 20) : []) {
    const link = sanitizeHttpUrl(j?.url);
    const posted = typeof j?.pubDate === "string" ? j.pubDate.slice(0, 10) : null;
    if (!link || !j?.jobTitle || !j?.companyName || isPostingTooOld(posted)) continue;
    candidates.push({
      title: String(j.jobTitle).trim(),
      company_name: String(j.companyName).trim(),
      location: String(j.jobGeo || "Remote").trim(),
      posted_at: posted,
      apply_link: link,
      source: "Jobicy",
    });
  }

  const indiaOnlyCandidates = candidates.filter((job) => isJobLocationInIndia(job.location));

  const scored = indiaOnlyCandidates
    .map((job) => {
      const hay = `${job.title} ${job.location}`.toLowerCase();
      const titleLower = job.title.toLowerCase();
      const normalizedTitle = titleLower.replace(/[-/]+/g, " ");
      const phraseHit =
        titleLower.includes(cleanRole.toLowerCase()) || normalizedTitle.includes(normalizedRoleQuery.toLowerCase())
          ? 30
          : 0;
      const specHits = specificTokens.filter((t) => normalizedTitle.includes(t) || titleLower.includes(t)).length * 14;
      const tokHits = roleTokens.filter((t) => normalizedTitle.includes(t) || titleLower.includes(t)).length * 10;
      const roleFamilyHit =
        /\b(engineer|developer|analyst|designer|scientist|architect|intern)\b/i.test(cleanRole) &&
        /\b(engineer|developer|analyst|designer|scientist|architect|intern)\b/i.test(job.title)
          ? 8
          : 0;
      const locMatch = cityToken && hay.includes(cityToken) ? 8 : 0;
      const score = phraseHit + specHits + tokHits + roleFamilyHit + locMatch;
      return { score, tokHits, specHits, phraseHit, job };
    })
    .filter((x) => x.phraseHit > 0 || x.specHits >= 14 || x.tokHits >= 18)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, 12).map((s) => s.job);
}

// Main entry point used by both the AI agent tool (search_jobs) and GET /jobs
export async function searchJobs(
  role: string,
  location: string,
  nextPageToken?: string | null,
  options?: { fetchImpl?: typeof fetch; bypassCache?: boolean; verifyUrls?: boolean }
): Promise<JobSearchResponse> {
  const cleanRole = role.trim();
  const locValidation = validateIndiaRequestedLocation(location);
  const cleanLocation = locValidation.normalizedLocation;
  const cleanToken = nextPageToken?.trim() || "";
  const portalLinks = buildLivePortalLinks(cleanRole || "Software Engineer", locValidation.valid ? cleanLocation : "India");

  if (!cleanRole || !cleanLocation) {
    return {
      role: cleanRole,
      location: cleanLocation,
      jobs: [],
      portal_links: portalLinks,
      next_page_token: null,
      cached: false,
      error: "NO_RESULTS",
      message: "Please provide both a job role and a city in India to search.",
    };
  }

  if (!locValidation.valid) {
    return {
      role: cleanRole,
      location: cleanLocation,
      jobs: [],
      portal_links: portalLinks,
      next_page_token: null,
      cached: false,
      error: "LOCATION_NOT_SUPPORTED",
      message:
        locValidation.message ||
        "I only provide job openings located in India (including India offices of US and global companies). Which Indian city should I search in?",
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

  const shouldFallbackToPublicFeeds =
    env.nodeEnv !== "test" && !options?.fetchImpl && !cleanToken && serpResult.jobs.length < 4;

  const publicFeedJobs = shouldFallbackToPublicFeeds
    ? await fetchPublicLiveBoardJobs(cleanRole, cleanLocation, fetch)
    : [];

  const combinedRaw = mergeJobSources([serpResult.jobs, publicFeedJobs], 14).filter((job) =>
    isJobLocationInIndia(job.location)
  );
  const shouldVerifyUrls = options?.verifyUrls ?? (env.nodeEnv !== "test" && !options?.fetchImpl);
  const verifiedJobs = shouldVerifyUrls && combinedRaw.length > 0
    ? await filterLiveVerifiedJobs(combinedRaw, options?.fetchImpl || fetch, 10)
    : combinedRaw.slice(0, 10);

  if (verifiedJobs.length === 0) {
    const errCode = serpResult.error || "NO_RESULTS";
    return {
      role: cleanRole,
      location: cleanLocation,
      jobs: [],
      portal_links: portalLinks,
      next_page_token: null,
      cached: false,
      error: errCode,
      message:
        serpResult.message ||
        `No active direct job listings matched "${cleanRole}" in "${cleanLocation}", so use the live LinkedIn, Indeed, Naukri, Glassdoor, Foundit, and Wellfound portal links below.`,
    };
  }

  const result: JobSearchResponse = {
    role: cleanRole,
    location: cleanLocation,
    jobs: verifiedJobs,
    portal_links: portalLinks,
    next_page_token: serpResult.next_page_token,
    cached: false,
    message: `Found ${verifiedJobs.length} live verified job opening${verifiedJobs.length === 1 ? "" : "s"} for "${cleanRole}" in "${cleanLocation}", plus direct live portal search links.`,
  };

  jobSearchCache.set(cacheKey, {
    expiresAt: now + JOB_CACHE_TTL_MS,
    value: result,
  });

  return result;
}
