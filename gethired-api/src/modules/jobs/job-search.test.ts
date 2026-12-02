import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearJobSearchCache,
  isJobLocationInIndia,
  isJobPostingLive,
  mergeJobSources,
  normalizeJobLocation,
  searchJobs,
} from "./job-search.service";

describe("SerpApi Job Search Module", () => {
  const originalKey = process.env.SERPAPI_API_KEY;

  beforeEach(() => {
    clearJobSearchCache();
    process.env.SERPAPI_API_KEY = "test-serpapi-key";
  });

  afterEach(() => {
    clearJobSearchCache();
    if (originalKey === undefined) {
      delete process.env.SERPAPI_API_KEY;
    } else {
      process.env.SERPAPI_API_KEY = originalKey;
    }
    vi.restoreAllMocks();
  });

  it("maps 'anywhere' to 'India' and merges multiple job sources without duplicates", () => {
    expect(normalizeJobLocation("anywhere")).toBe("India");
    expect(normalizeJobLocation("Hyderabad")).toBe("Hyderabad");

    const merged = mergeJobSources(
      [
        [
          {
            title: "Python Developer",
            company_name: "Acme Tech",
            location: "Hyderabad",
            posted_at: "2 days ago",
            apply_link: "https://example.com/1",
          },
          {
            title: "Python Developer",
            company_name: "Acme Tech",
            location: "Hyderabad",
            posted_at: "2 days ago",
            apply_link: "https://example.com/duplicate",
          },
        ],
        [
          {
            title: "Python Developer",
            company_name: "Acme Tech",
            location: "Hyderabad",
            posted_at: "1 day ago",
            apply_link: "https://adzuna.example.com/dup",
          },
          {
            title: "Backend Python Engineer",
            company_name: "Beta Labs",
            location: "Bengaluru",
            posted_at: null,
            apply_link: "https://adzuna.example.com/2",
          },
        ],
      ],
      10
    );

    expect(merged).toHaveLength(2);
    expect(merged[0].apply_link).toBe("https://example.com/1");
    expect(merged[1].title).toBe("Backend Python Engineer");
  });

  it("parses up to 10 unique SerpApi Google Jobs, falls back to share_link, and caches for 1 hour", async () => {
    const rawJobs = Array.from({ length: 12 }, (_, idx) => ({
      title: idx === 1 ? "Python Developer" : `Python Role ${idx}`,
      company_name: idx === 1 ? "Alpha Corp" : `Company ${idx}`,
      location: "Hyderabad, India",
      detected_extensions: idx === 0 ? { posted_at: "3 days ago" } : undefined,
      apply_options:
        idx === 2
          ? []
          : [
              { title: "LinkedIn", link: `https://jobs.example.com/apply/${idx}` },
              { title: "Indeed", link: `https://indeed.example.com/apply/${idx}` },
            ],
      share_link: `https://share.google/jobs/${idx}`,
    }));
    // Make index 0 match index 1 to confirm duplicate removal
    rawJobs[0].title = "Python Developer";
    rawJobs[0].company_name = "Alpha Corp";

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          jobs_results: rawJobs,
          serpapi_pagination: { next_page_token: "token_page_2" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const first = await searchJobs("Python Developer", "Hyderabad", null, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(first.cached).toBe(false);
    expect(first.jobs).toHaveLength(10);
    expect(first.next_page_token).toBe("token_page_2");
    expect(first.jobs[0]).toEqual({
      title: "Python Developer",
      company_name: "Alpha Corp",
      location: "Hyderabad, India",
      posted_at: "3 days ago",
      apply_link: "https://jobs.example.com/apply/0",
    });
    // Row 2 has empty apply_options, so it falls back to share_link
    expect(first.jobs.some((j) => j.apply_link === "https://share.google/jobs/2")).toBe(true);

    // Same role + location hits the 1-hour cache without calling SerpApi again
    const cachedHit = await searchJobs("python developer ", "hyderabad", null, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(cachedHit.cached).toBe(true);
    expect(cachedHit.jobs).toHaveLength(10);

    // Next page token performs a fresh fetch
    const page2 = await searchJobs("Python Developer", "Hyderabad", "token_page_2", {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(page2.cached).toBe(false);
  });

  it("returns friendly error messages without crashing for missing key, invalid key, limit, network, and empty results", async () => {
    delete process.env.SERPAPI_API_KEY;
    const missing = await searchJobs("Python Developer", "Hyderabad");
    expect(missing.error).toBe("MISSING_API_KEY");
    expect(missing.jobs).toEqual([]);
    expect(missing.message).toMatch(/SERPAPI_API_KEY/i);

    process.env.SERPAPI_API_KEY = "bad-key";
    const invalidRes = await searchJobs("Python Developer", "Hyderabad", null, {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: "Invalid API key." }), { status: 401 })) as typeof fetch,
    });
    expect(invalidRes.error).toBe("INVALID_API_KEY");
    expect(invalidRes.jobs).toEqual([]);

    const limitRes = await searchJobs("Data Analyst", "India", null, {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: "Your account has run out of searches." }), { status: 429 })) as typeof fetch,
    });
    expect(limitRes.error).toBe("RATE_LIMIT_REACHED");

    const netRes = await searchJobs("Backend Developer", "Pune", null, {
      fetchImpl: (async () => {
        throw new Error("ECONNRESET");
      }) as typeof fetch,
    });
    expect(netRes.error).toBe("NETWORK_ERROR");

    const emptyRes = await searchJobs("Niche Astronaut", "Hyderabad", null, {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ jobs_results: [] }), { status: 200 })) as typeof fetch,
    });
    expect(emptyRes.error).toBe("NO_RESULTS");
    expect(emptyRes.portal_links?.some((p) => p.portal === "linkedin" && p.url.includes("f_TPR=r2592000"))).toBe(true);
    expect(emptyRes.portal_links?.some((p) => p.portal === "glassdoor")).toBe(true);
    expect(emptyRes.portal_links?.some((p) => p.portal === "foundit")).toBe(true);
  });

  it("filters out expired 404/HTML job links when URL verification is enabled", async () => {
    const verifyFetch = vi.fn(async (input: URL | RequestInfo) => {
      const u = String(input);
      if (u.includes("serpapi.com")) {
        return new Response(
          JSON.stringify({
            jobs_results: [
              {
                title: "Live Python Engineer",
                company_name: "ActiveCo",
                location: "Hyderabad, India",
                apply_options: [{ link: "https://jobs.example.com/active-role" }],
              },
              {
                title: "Closed Python Engineer",
                company_name: "DeadCo",
                location: "Hyderabad, India",
                apply_options: [{ link: "https://jobs.example.com/expired-role" }],
              },
              {
                title: "Not Found Role",
                company_name: "GoneCo",
                location: "Hyderabad, India",
                apply_options: [{ link: "https://jobs.example.com/missing-role" }],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("active-role")) {
        return new Response("<html><body>Apply now for Live Python Engineer</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (u.includes("expired-role")) {
        return new Response("<html><body>Sorry, this job has expired.</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    expect(await isJobPostingLive("https://jobs.example.com/active-role", verifyFetch as unknown as typeof fetch)).toBe(true);
    expect(await isJobPostingLive("https://jobs.example.com/expired-role", verifyFetch as unknown as typeof fetch)).toBe(false);
    expect(await isJobPostingLive("https://jobs.example.com/missing-role", verifyFetch as unknown as typeof fetch)).toBe(false);

    const res = await searchJobs("Python Engineer", "Hyderabad", null, {
      fetchImpl: verifyFetch as unknown as typeof fetch,
      verifyUrls: true,
    });
    expect(res.jobs).toHaveLength(1);
    expect(res.jobs[0].title).toBe("Live Python Engineer");
    expect(res.portal_links?.length).toBeGreaterThanOrEqual(5);
  });

  it("allows US-based companies hiring in India while excluding US and other non-India locations", async () => {
    expect(isJobLocationInIndia("Hyderabad, Telangana, India")).toBe(true);
    expect(isJobLocationInIndia("Bengaluru, Karnataka")).toBe(true);
    expect(isJobLocationInIndia("United States")).toBe(false);
    expect(isJobLocationInIndia("Seattle, WA")).toBe(false);
    expect(isJobLocationInIndia("Berlin, Germany")).toBe(false);
    expect(isJobLocationInIndia("Remote (Worldwide)")).toBe(false);

    // Reject requesting US or other non-India cities directly
    const usRequest = await searchJobs("Software Engineer", "New York");
    expect(usRequest.error).toBe("LOCATION_NOT_SUPPORTED");
    expect(usRequest.jobs).toEqual([]);
    expect(usRequest.message).toMatch(/only provide job openings located in india/i);

    const mixedMockFetch = vi.fn(async (input: URL | RequestInfo) => {
      const reqUrl = String(input);
      expect(reqUrl).toContain("gl=in");
      return new Response(
        JSON.stringify({
          jobs_results: [
            {
              title: "Software Engineer II",
              company_name: "Microsoft",
              location: "Hyderabad, Telangana, India",
              apply_options: [{ link: "https://careers.microsoft.com/india-role" }],
            },
            {
              title: "Backend Engineer",
              company_name: "Google",
              location: "Bengaluru, Karnataka",
              apply_options: [{ link: "https://careers.google.com/bengaluru-role" }],
            },
            {
              title: "Software Engineer",
              company_name: "Amazon",
              location: "Seattle, WA, United States",
              apply_options: [{ link: "https://amazon.jobs/seattle-role" }],
            },
            {
              title: "Platform Engineer",
              company_name: "Stripe",
              location: "Dublin, Ireland",
              apply_options: [{ link: "https://stripe.com/jobs/dublin" }],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const indiaResults = await searchJobs("Software Engineer", "anywhere", null, {
      fetchImpl: mixedMockFetch as unknown as typeof fetch,
    });
    expect(indiaResults.location).toBe("India");
    expect(indiaResults.jobs).toHaveLength(2);
    expect(indiaResults.jobs.map((j) => j.company_name)).toEqual(["Microsoft", "Google"]);
    expect(indiaResults.portal_links?.some((p) => p.url.includes("in.indeed.com"))).toBe(true);
    expect(indiaResults.portal_links?.some((p) => p.url.includes("glassdoor.co.in"))).toBe(true);
  });
});
