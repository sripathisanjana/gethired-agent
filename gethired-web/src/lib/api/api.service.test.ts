import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAuthTokens, getAccessToken, getRefreshToken, saveAuthTokens } from "@/lib/auth/token-storage";
import { apiApplyProposal, apiFetchMoreJobs, apiRejectProposal, fetchApi, streamAiChat } from "./api.service";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

describe("api.service auth refresh & SSE streaming", () => {
  beforeEach(() => {
    const ls = createMemoryStorage();
    (globalThis as any).window = { localStorage: ls };
    saveAuthTokens("expired-access", "valid-refresh-1");
  });

  afterEach(() => {
    clearAuthTokens();
    vi.restoreAllMocks();
    delete (globalThis as any).window;
  });

  it("performs single-flight token refresh on 401 and retries request with new Bearer token", async () => {
    const fetchMock = vi
      .fn()
      // 1. Initial GET returns 401
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "UNAUTHORIZED" }), { status: 401 })
      )
      // 2. Single-flight /api/auth/refresh succeeds
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ accessToken: "fresh-access-2", refreshToken: "fresh-refresh-2" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      // 3. Retried GET succeeds
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ resumes: [{ id: "r1", name: "My Resume" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const data = await fetchApi<{ resumes: Array<{ id: string }> }>("/api/resumes");
    expect(data.resumes[0].id).toBe("r1");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getAccessToken()).toBe("fresh-access-2");
    expect(getRefreshToken()).toBe("fresh-refresh-2");
  });

  it("parses chunked SSE streams including text-delta, tool-call, proposal, navigation, and done events", async () => {
    const encoder = new TextEncoder();
    const ssePart1 =
      `event: meta\ndata: ${JSON.stringify({ conversationId: "c1", provider: "google", model: "gemini-2.5-flash" })}\n\n` +
      `event: text-delta\ndata: ${JSON.stringify({ delta: "Added " })}\n\n` +
      `event: tool-call\ndata: ${JSON.stringify({ toolName: "create_edit_proposal" })}\n\n`;
    const ssePart2 =
      `event: text-delta\ndata: ${JSON.stringify({ delta: "skills." })}\n\n` +
      `event: navigation\ndata: ${JSON.stringify({ type: "open_url", platform: "github", url: "https://github.com/torvalds", label: "Open torvalds's GitHub Profile" })}\n\n` +
      `event: job-suggestions\ndata: ${JSON.stringify({ resumeSource: "uploaded", experienceLevel: "entry", detectedLocation: "Remote", workMode: "any", detectedSkills: ["Node.js"], suggestedRoles: [], liveOpenings: [], portalSearchLinks: [], liveFeedStatus: "offline_or_empty", disclaimer: "Links ready" })}\n\n` +
      `event: job-search\ndata: ${JSON.stringify({ role: "Python Developer", location: "Hyderabad", jobs: [], next_page_token: "tok2", cached: false, message: "Found jobs" })}\n\n` +
      `event: proposal\ndata: ${JSON.stringify({ proposalId: "p1", section: "skills", operation: "add", status: "pending" })}\n\n` +
      `event: done\ndata: ${JSON.stringify({ conversationId: "c1", message: "Added skills.", proposals: [{ proposalId: "p1" }], actions: [{ type: "open_url", platform: "github", url: "https://github.com/torvalds", label: "Open torvalds's GitHub Profile" }] })}\n\n`;

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePart1));
        controller.enqueue(encoder.encode(ssePart2));
        controller.close();
      },
    });

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    ) as unknown as typeof fetch;

    let text = "";
    const events: string[] = [];
    const proposals: any[] = [];
    const navActions: any[] = [];
    const suggestions: any[] = [];
    const searches: any[] = [];

    await streamAiChat(
      "res-1",
      { message: "Add Python" },
      {
        onMeta: () => events.push("meta"),
        onTextDelta: (d) => {
          text += d;
        },
        onToolCall: () => events.push("tool-call"),
        onNavigation: (action) => {
          events.push("navigation");
          navActions.push(action);
        },
        onJobSuggestions: (sug) => {
          events.push("job-suggestions");
          suggestions.push(sug);
        },
        onJobSearch: (res) => {
          events.push("job-search");
          searches.push(res);
        },
        onProposal: (p) => {
          events.push("proposal");
          proposals.push(p);
        },
        onDone: () => events.push("done"),
      }
    );

    expect(text).toBe("Added skills.");
    expect(events).toEqual(["meta", "tool-call", "navigation", "job-suggestions", "job-search", "proposal", "done"]);
    expect(proposals[0].proposalId).toBe("p1");
    expect(navActions[0]).toMatchObject({ platform: "github", url: "https://github.com/torvalds" });
    expect(suggestions[0]).toMatchObject({ resumeSource: "uploaded" });
    expect(searches[0]).toMatchObject({ role: "Python Developer", next_page_token: "tok2" });

    // Verify /api/jobs pagination client helper
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          role: "Python Developer",
          location: "Hyderabad",
          jobs: [{ title: "Python Dev", company_name: "Acme", location: "Hyderabad", posted_at: "1 day ago", apply_link: "https://example.com/apply" }],
          next_page_token: null,
          cached: false,
          message: "Found 1 job opening",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;
    const more = await apiFetchMoreJobs({
      role: "Python Developer",
      location: "Hyderabad",
      nextPageToken: "tok2",
    });
    expect(more.jobs[0].apply_link).toBe("https://example.com/apply");
    expect(more.next_page_token).toBeNull();
  });

  it("handles proposal acceptance, stale VERSION_CONFLICT errors, and declining proposals cleanly", async () => {
    const fetchMock = vi
      .fn()
      // 1. Accept returns 409 VERSION_CONFLICT
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: "VERSION_CONFLICT", message: "Resume was modified since proposal." }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        )
      )
      // 2. Decline succeeds cleanly
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, proposal: { proposalId: "p1", status: "rejected" } }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(apiApplyProposal("res-1", "p1", false)).rejects.toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
    });

    const declined = await apiRejectProposal("res-1", "p1");
    expect(declined.success).toBe(true);
    expect(declined.proposal.status).toBe("rejected");
  });
});
