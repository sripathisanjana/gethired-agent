import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearJobSearchCache,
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
  });
});
