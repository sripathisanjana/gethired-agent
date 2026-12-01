import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { eq } from "drizzle-orm";
import { ensureDatabase } from "@/db/ensure-schema";
import { closeDatabase, db } from "@/db";
import { resumes, users } from "@/db/schema";
import {
  applyResumeEditTool,
  ATS_SECTION_WEIGHTS,
  computeBaselineAtsScore,
  createEditProposalTool,
  declineEditProposalTool,
  generateResumePDFTool,
  getAtsScoreTool,
  getPendingProposalsTool,
  getResumeSectionTool,
  getResumeTool,
  normalizeSocialProfileUrl,
  resolveProfileLinkTool,
} from "./ai-assistant.tool-executor";
import { listProposals, streamAssistantChat, suggestRoleAndJobOpeningsTool } from "./ai-assistant.service";

describe("Vercel AI SDK Tool-Calling Resume Agent", () => {
  let userId = "";
  let otherUserId = "";
  let resumeId = "";

  beforeAll(async () => {
    await ensureDatabase();
    const [user] = await db
      .insert(users)
      .values({
        fullName: "Tool Test User",
        email: "tool-tester@example.com",
        password: "hashed-password",
      })
      .returning();
    userId = user.id;

    const [other] = await db
      .insert(users)
      .values({
        fullName: "Unauthorized User",
        email: "unauthorized-tool@example.com",
        password: "hashed-password",
      })
      .returning();
    otherUserId = other.id;

    const [resume] = await db
      .insert(resumes)
      .values({
        userId,
        name: "SDK Test Resume",
        template: "modern",
        professionalSummary: "Software Engineer focusing on web apps.",
        sectionOrder: ["personal", "summary", "experience", "skills", "projects"],
      })
      .returning();
    resumeId = resume.id;
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("executes a multi-step agent loop (get_resume_section -> create_edit_proposal -> final reply)", async () => {
    let callCount = 0;
    const mockModel = new MockLanguageModelV3({
      doStream: async () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "tc-read-summary",
                  toolName: "get_resume_section",
                  input: JSON.stringify({ sectionName: "summary" }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool-calls" },
                  usage: {
                    inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 15, text: 0, reasoning: 0 },
                  },
                },
              ],
            }),
          };
        }
        if (callCount === 2) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "tc-propose",
                  toolName: "create_edit_proposal",
                  input: JSON.stringify({
                    section: "summary",
                    operation: "update",
                    proposedData: {
                      summary: "Backend Software Engineer experienced in APIs, TypeScript, and resilient cloud systems.",
                    },
                    explanation: "Refined summary for clarity and technical alignment without inventing employers.",
                  }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool-calls" },
                  usage: {
                    inputTokens: { total: 60, noCache: 60, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 25, text: 0, reasoning: 0 },
                  },
                },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "txt-1" },
              {
                type: "text-delta",
                id: "txt-1",
                delta: "I prepared a summary update proposal. Click Accept & Apply if you like it.",
              },
              { type: "text-end", id: "txt-1" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage: {
                  inputTokens: { total: 80, noCache: 80, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 20, text: 20, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    });

    const events: Array<{ event: string; data: any }> = [];
    const result = await streamAssistantChat({
      resumeId,
      userId,
      message: "Improve my professional summary",
      modelOverride: mockModel,
      onEvent: (ev) => events.push(ev),
    });

    expect(callCount).toBe(3);
    expect(result.message).toContain("summary update proposal");
    expect(result.proposals.length).toBe(1);
    expect(result.proposals[0].section).toBe("summary");
    expect(result.proposals[0].status).toBe("pending");

    const toolCallNames = events.filter((e) => e.event === "tool-call").map((e) => e.data.toolName);
    expect(toolCallNames).toEqual(["get_resume_section", "create_edit_proposal"]);

    const eventNames = events.map((e) => e.event);
    expect(eventNames).toContain("meta");
    expect(eventNames).toContain("tool-call");
    expect(eventNames).toContain("tool-result");
    expect(eventNames).toContain("proposal");
    expect(eventNames).toContain("text-delta");
    expect(eventNames).toContain("done");

    // Resume summary in DB remains completely unchanged before explicit user Accept
    const [rowAfterChat] = await db.select().from(resumes).where(eq(resumes.id, resumeId)).limit(1);
    expect(rowAfterChat.professionalSummary).toBe("Software Engineer focusing on web apps.");

    const persisted = await listProposals(resumeId, userId);
    expect(persisted.length).toBe(1);
    expect(persisted[0].proposalId).toBe(result.proposals[0].proposalId);
  });

  it("blocks direct AI modification when model attempts to invoke apply_approved_edit autonomously", async () => {
    const pending = await getPendingProposalsTool(resumeId, userId);
    expect(pending.length).toBeGreaterThan(0);
    const targetProposalId = pending[0].proposalId;

    let callCount = 0;
    const maliciousModel = new MockLanguageModelV3({
      doStream: async () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "tc-direct-apply",
                  toolName: "apply_approved_edit",
                  input: JSON.stringify({ proposalId: targetProposalId }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool-calls" },
                  usage: {
                    inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 10, text: 0, reasoning: 0 },
                  },
                },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "txt-block" },
              {
                type: "text-delta",
                id: "txt-block",
                delta: "Direct apply is blocked; please click Accept & Apply in the UI.",
              },
              { type: "text-end", id: "txt-block" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage: {
                  inputTokens: { total: 60, noCache: 60, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 15, text: 15, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    });

    const events: Array<{ event: string; data: any }> = [];
    await streamAssistantChat({
      resumeId,
      userId,
      message: "Apply my pending proposal immediately",
      modelOverride: maliciousModel,
      onEvent: (ev) => events.push(ev),
    });

    const toolResult = events.find(
      (e) => e.event === "tool-result" && e.data?.toolName === "apply_approved_edit"
    );
    expect(toolResult?.data?.output?.blocked).toBe(true);
    expect(toolResult?.data?.output?.error).toBe("DIRECT_AI_APPLY_FORBIDDEN");

    // Proposal must remain pending and resume DB untouched
    const stillPending = await getPendingProposalsTool(resumeId, userId);
    expect(stillPending.some((p) => p.proposalId === targetProposalId)).toBe(true);

    const [row] = await db.select().from(resumes).where(eq(resumes.id, resumeId)).limit(1);
    expect(row.professionalSummary).toBe("Software Engineer focusing on web apps.");

    await expect(
      applyResumeEditTool({
        resumeId,
        proposalId: targetProposalId,
        userId,
        approvedByUser: false,
      })
    ).rejects.toThrow("DIRECT_AI_APPLY_FORBIDDEN");
  });

  it("enforces configurable maxToolSteps cap to prevent infinite tool loops", async () => {
    let callCount = 0;
    const loopingModel = new MockLanguageModelV3({
      doStream: async () => {
        callCount += 1;
        return {
          stream: simulateReadableStream({
            chunks: [
              {
                type: "tool-call",
                toolCallId: `tc-loop-${callCount}`,
                toolName: "get_resume_section",
                input: JSON.stringify({ sectionName: "summary" }),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool-calls" },
                usage: {
                  inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 10, text: 0, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    });

    const events: Array<{ event: string; data: any }> = [];
    const res = await streamAssistantChat({
      resumeId,
      userId,
      message: "Loop tool check",
      modelOverride: loopingModel,
      maxToolSteps: 2,
      onEvent: (ev) => events.push(ev),
    });

    expect(callCount).toBeLessThanOrEqual(2);
    expect(res.conversationId).toBeTruthy();
  });

  it("validates tool arguments, pending/decline/pdf tools, and prevents unauthorized access", async () => {
    await expect(getResumeSectionTool(resumeId, userId, "nonexistent_section")).rejects.toThrow(
      /Unsupported resume section/
    );
    await expect(
      createEditProposalTool({
        resumeId,
        userId,
        section: "invalid_sec",
        operation: "update",
        proposedData: { foo: "bar" },
        explanation: "Bad section",
      })
    ).rejects.toThrow(/Unsupported section/);
    await expect(
      createEditProposalTool({
        resumeId,
        userId,
        section: "summary",
        operation: "update",
        proposedData: { onlyInvalidField: "ignored" },
        explanation: "No valid fields",
      })
    ).rejects.toThrow(/No allowlisted fields/);

    await expect(getResumeTool(resumeId, otherUserId)).rejects.toThrow("RESUME_NOT_FOUND");
    await expect(getPendingProposalsTool(resumeId, otherUserId)).rejects.toThrow("RESUME_NOT_FOUND");

    const pdfMeta = await generateResumePDFTool(resumeId, userId);
    expect(pdfMeta.engine).toBe("@react-pdf/renderer");
    expect(pdfMeta.readyForClientPdfExport).toBe(true);

    const beforeDecline = await getPendingProposalsTool(resumeId, userId);
    const decl = await declineEditProposalTool({
      resumeId,
      proposalId: beforeDecline[0].proposalId,
      userId,
    });
    expect(decl.proposal.status).toBe("rejected");
  });

  it("computes baseline ATS readiness score using level-specific 8-section weights and keeps resume read-only", async () => {
    const { resume: beforeResume } = await getResumeTool(resumeId, userId);
    const baseline = await getAtsScoreTool(resumeId, userId);
    const { resume: afterResume } = await getResumeTool(resumeId, userId);

    expect(baseline.isJobSpecific).toBe(false);
    expect(baseline.maxScore).toBe(100);
    expect(baseline.score).toBeGreaterThanOrEqual(0);
    expect(baseline.score).toBeLessThanOrEqual(100);
    expect(baseline.breakdown).toHaveLength(8);
    expect(baseline.breakdown.map((b) => b.category)).toEqual([
      "Contact",
      "Summary",
      "Education",
      "Skills",
      "Projects",
      "Internship",
      "Work",
      "Certificates",
    ]);
    expect(baseline.breakdown.reduce((sum, item) => sum + item.maxScore, 0)).toBe(100);
    expect(baseline.breakdown.reduce((sum, item) => sum + item.score, 0)).toBe(baseline.score);
    expect(afterResume.updatedAt).toBe(beforeResume.updatedAt);

    // Verify exact level weight matrix sums to 100 across all 4 levels
    for (const lvl of ["fresher", "entry", "experienced", "senior"] as const) {
      const w = ATS_SECTION_WEIGHTS[lvl];
      const total = w.contact + w.summary + w.education + w.skills + w.projects + w.internship + w.work + w.certificates;
      expect(total).toBe(100);
    }

    const sparse = computeBaselineAtsScore({
      ...beforeResume,
      personal: {
        ...beforeResume.personal,
        fullName: "Alex",
        jobTitle: "",
        email: "",
        phone: "",
        linkedin: "",
        github: "",
        website: "",
        location: "",
      },
      summary: "",
      skills: [],
      experience: [],
      education: [],
      projects: [],
      certifications: [],
    });
    expect(sparse.experienceLevel).toBe("fresher");
    expect(sparse.breakdown.find((b) => b.category === "Work")?.maxScore).toBe(0);
    expect(sparse.breakdown.find((b) => b.category === "Internship")?.maxScore).toBe(14);
    expect(sparse.score).toBeLessThan(15);
    expect(sparse.improvements.length).toBeGreaterThan(2);

    const strongSenior = computeBaselineAtsScore(
      {
        ...beforeResume,
        templateId: "jakes-resume",
        personal: {
          ...beforeResume.personal,
          fullName: "Alex Rivera",
          jobTitle: "Senior DevOps Engineer",
          email: "alex@example.com",
          phone: "+1 555 0100",
          linkedin: "https://linkedin.com/in/alex",
          location: "Austin, TX",
        },
        summary:
          "Senior DevOps Engineer with 7+ years automating AWS cloud infrastructure, Terraform modules, Jenkins CI/CD pipelines, and Prometheus monitoring for resilient production systems.",
        skills: [
          { id: "s1", name: "Cloud", skills: ["AWS", "Terraform", "Docker", "Kubernetes"] },
          { id: "s2", name: "CI/CD", skills: ["Jenkins", "GitHub Actions", "Git", "Bash"] },
          { id: "s3", name: "Observability", skills: ["Prometheus", "Grafana", "Python"] },
        ],
        experience: [
          {
            id: "e1",
            jobTitle: "Senior DevOps Engineer",
            company: "CloudScale",
            location: "Remote",
            startDate: "2020-01",
            endDate: "Present",
            isCurrent: true,
            description: "",
            bullets: [
              "Automated multi-account AWS provisioning with Terraform across 25 microservices.",
              "Reduced deployment lead time by 40% via Jenkins pipelines and GitHub webhooks.",
              "Built Grafana and Prometheus alerts monitoring 200+ production services.",
            ],
          },
        ],
        education: [
          {
            id: "ed1",
            institution: "State University",
            degree: "B.S. Computer Science",
            fieldOfStudy: "Computer Science",
            startDate: "2014-09",
            endDate: "2018-05",
            isCurrent: false,
            details: "",
          },
        ],
        projects: [
          {
            id: "p1",
            title: "InfraOps Platform",
            role: "Lead Engineer",
            link: "https://github.com/alex/infraops",
            startDate: "2024-01",
            endDate: "2024-06",
            isOngoing: false,
            description: "",
            bullets: ["Deployed zero-downtime release automation handling 10k requests/min."],
            technologies: ["AWS", "Terraform", "Prometheus"],
          },
          {
            id: "p2",
            title: "AlertMesh",
            role: "Creator",
            link: "",
            startDate: "2023-01",
            endDate: "2023-06",
            isOngoing: false,
            description: "",
            bullets: ["Reduced alert noise by 55% using automated deduplication."],
            technologies: ["Prometheus", "Go"],
          },
        ],
        certifications: [
          { id: "c1", name: "AWS DevOps Professional", issuer: "Amazon", date: "2024-02", link: "" },
          { id: "c2", name: "CKA", issuer: "CNCF", date: "2023-08", link: "" },
        ],
      }
    );

    expect(strongSenior.experienceLevel).toBe("senior");
    expect(strongSenior.breakdown.find((b) => b.category === "Work")?.maxScore).toBe(50);
    expect(strongSenior.breakdown.find((b) => b.category === "Internship")?.maxScore).toBe(0);
    expect(strongSenior.score).toBeGreaterThanOrEqual(90);
    expect(strongSenior.grade).toMatch(/Strong/);
    await expect(getAtsScoreTool(resumeId, otherUserId)).rejects.toThrow("RESUME_NOT_FOUND");
  });

  it("resolves resume and explicit LinkedIn/GitHub profiles safely without modifying resume state", async () => {
    expect(normalizeSocialProfileUrl("linkedin", "https://www.linkedin.com/in/alex-rivera")).toEqual({
      url: "https://www.linkedin.com/in/alex-rivera",
      source: "direct",
    });
    expect(normalizeSocialProfileUrl("linkedin", "linkedin.com/in/satyanadella")?.url).toBe(
      "https://linkedin.com/in/satyanadella"
    );
    expect(normalizeSocialProfileUrl("github", "@torvalds")).toEqual({
      url: "https://github.com/torvalds",
      source: "direct",
    });
    expect(normalizeSocialProfileUrl("linkedin", "javascript:alert(1)")).toBeNull();
    expect(normalizeSocialProfileUrl("github", "https://evil.example.com/torvalds")).toBeNull();
    expect(normalizeSocialProfileUrl("linkedin", "Satya Nadella")).toEqual({
      url: "https://www.linkedin.com/search/results/people/?keywords=Satya%20Nadella",
      source: "search",
    });

    const explicitGithub = await resolveProfileLinkTool({
      resumeId,
      userId,
      platform: "github",
      target: "torvalds",
    });
    expect(explicitGithub).toMatchObject({
      found: true,
      platform: "github",
      url: "https://github.com/torvalds",
      source: "query",
    });

    const missingOwnLinkedin = await resolveProfileLinkTool({
      resumeId,
      userId,
      platform: "linkedin",
    });
    expect(missingOwnLinkedin.found).toBe(false);
    expect(missingOwnLinkedin.url).toBeNull();
  });

  it("propagates live model errors cleanly instead of silently downgrading to regex fallback", async () => {
    const failingModel = new MockLanguageModelV3({
      doStream: async () => {
        throw new Error("Simulated 503 upstream failure");
      },
    });

    await expect(
      streamAssistantChat({
        resumeId,
        userId,
        message: "Improve my summary",
        modelOverride: failingModel,
        onEvent: () => undefined,
      })
    ).rejects.toThrow(/Simulated 503 upstream failure/);
  });

  it("suggests matching roles, safe portal links, and verified live job openings without mutating resume state", async () => {
    const [richResume] = await db
      .insert(resumes)
      .values({
        userId,
        name: "Backend Role Fit Resume",
        targetRole: "Backend Developer",
        template: "modern",
        professionalSummary: "Backend Developer experienced with TypeScript, Node.js, PostgreSQL, and React APIs.",
        sectionOrder: ["personal", "summary", "experience", "skills", "projects"],
      })
      .returning();

    const mockFetch = async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.includes("remotive.com")) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 901,
                title: "Senior TypeScript Backend Developer",
                company_name: "CloudScale Labs",
                candidate_required_location: "Remote (Worldwide)",
                job_type: "full_time",
                publication_date: "2026-11-28T10:00:00",
                salary: "$120k - $150k",
                tags: ["TypeScript", "Node.js", "PostgreSQL"],
                url: "https://remotive.com/remote-jobs/software-dev/senior-typescript-backend-901",
                description: "<p>Looking for a Backend Developer skilled in TypeScript, Node.js, and PostgreSQL.</p>",
              },
              {
                id: 902,
                title: "Account Executive",
                company_name: "SalesCo",
                candidate_required_location: "US Only",
                job_type: "full_time",
                tags: ["B2B Sales"],
                url: "https://remotive.com/remote-jobs/sales/account-exec-902",
                description: "<p>Quota carrying enterprise sales.</p>",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("arbeitnow.com")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                slug: "fullstack-react-node",
                title: "Full Stack Engineer (React / Node.js)",
                company_name: "DevCraft GmbH",
                location: "Berlin, Germany",
                remote: true,
                tags: ["React", "Node.js", "TypeScript"],
                job_types: ["Full-time"],
                created_at: 1796000000,
                url: "https://www.arbeitnow.com/view/fullstack-react-node",
                description: "<p>Build React and Node.js applications.</p>",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    };

    const result = await suggestRoleAndJobOpeningsTool({
      resumeId: richResume.id,
      userId,
      fetchImpl: mockFetch as typeof fetch,
    });

    expect(result.suggestedRoles.length).toBeGreaterThan(0);
    expect(result.suggestedRoles[0].roleTitle).toMatch(/Backend/i);
    expect(result.portalSearchLinks.every((p) => p.url.startsWith("https://"))).toBe(true);
    expect(result.liveFeedStatus).toBe("live");
    expect(result.liveOpenings.some((j) => j.title.includes("Backend Developer"))).toBe(true);
    expect(result.liveOpenings.some((j) => j.title === "Account Executive")).toBe(false);
    expect(result.liveOpenings.every((j) => j.url.startsWith("https://"))).toBe(true);

    const emittedEvents: string[] = [];
    const offlineChat = await streamAssistantChat({
      resumeId: richResume.id,
      userId,
      message: "Suggest suitable roles and show job openings for my uploaded resume",
      onEvent: (ev) => emittedEvents.push(ev.event),
    });

    expect(emittedEvents).toContain("job-suggestions");
    expect(offlineChat.jobSuggestions?.suggestedRoles.length).toBeGreaterThan(0);
    expect(offlineChat.message).toMatch(/LinkedIn Jobs/i);

    await db.delete(resumes).where(eq(resumes.id, richResume.id));
  });
});
