import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { eq } from "drizzle-orm";
import { ensureDatabase } from "@/db/ensure-schema";
import { closeDatabase, db } from "@/db";
import { aiChatMessages, chatConversations, experiences, projects, resumes, users } from "@/db/schema";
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
  manageResumeSectionTool,
  moveResumeContentTool,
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
                company_name: "CloudScale US Inc.",
                candidate_required_location: "Bengaluru, India",
                job_type: "full_time",
                publication_date: "2026-11-28T10:00:00",
                salary: "$120k - $150k",
                tags: ["TypeScript", "Node.js", "PostgreSQL"],
                url: "https://remotive.com/remote-jobs/software-dev/senior-typescript-backend-901",
                description: "<p>Looking for a Backend Developer skilled in TypeScript, Node.js, and PostgreSQL.</p>",
              },
              {
                id: 903,
                title: "Senior TypeScript Backend Developer (US Hub)",
                company_name: "CloudScale US Inc.",
                candidate_required_location: "San Francisco, CA / United States",
                job_type: "full_time",
                publication_date: "2026-11-28T10:00:00",
                tags: ["TypeScript", "Node.js", "PostgreSQL"],
                url: "https://remotive.com/remote-jobs/software-dev/us-backend-903",
                description: "<p>US-based Backend Developer role in San Francisco.</p>",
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
    expect(result.liveOpenings.some((j) => j.title.includes("Backend Developer") && j.location.includes("Bengaluru"))).toBe(true);
    expect(result.liveOpenings.some((j) => j.location.includes("San Francisco") || j.location.includes("Berlin"))).toBe(false);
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

  it("supports adding/removing sub-bullets under existing items, section reordering, and cross-section moves", async () => {
    const [moveResume] = await db
      .insert(resumes)
      .values({
        userId,
        name: "Section Move & Sub-Bullet Resume",
        template: "modern",
        sectionOrder: ["personal", "summary", "experience", "internships", "education", "skills", "projects"],
        customSections: [
          {
            id: "volunteer",
            title: "Volunteer Experience",
            content: "",
            items: ["Mentored first-year students in web development"],
          },
        ],
      })
      .returning();

    const [workRow] = await db
      .insert(experiences)
      .values({
        resumeId: moveResume.id,
        jobTitle: "Backend Engineer",
        company: "CoreStack",
        employmentType: "Full-time",
        bulletPoints: ["Built REST APIs in TypeScript"],
        description: "Built REST APIs in TypeScript",
        displayOrder: 0,
      })
      .returning();

    await db.insert(experiences).values({
      resumeId: moveResume.id,
      jobTitle: "Software Intern",
      company: "StartUp Labs",
      employmentType: "Internship",
      bulletPoints: ["Automated nightly test suite"],
      description: "Automated nightly test suite",
      displayOrder: 1,
    });

    await db.insert(projects).values({
      resumeId: moveResume.id,
      name: "AI Job Tracker",
      technologies: "TypeScript, PostgreSQL",
      bulletPoints: ["Indexed 500+ job feeds with Redis caching"],
      description: "Indexed 500+ job feeds with Redis caching",
      displayOrder: 0,
    });

    // 1. Add a sub-bullet under an existing experience using addBullets (must preserve existing bullets)
    const addBulletProp = await createEditProposalTool({
      resumeId: moveResume.id,
      userId,
      section: "experience",
      operation: "update",
      targetId: "Backend Engineer",
      proposedData: { addBullets: ["Reduced database query latency by 35% with composite indexes"] },
      explanation: "Add performance sub-bullet under Backend Engineer",
    });
    const afterBullet = await applyResumeEditTool({
      resumeId: moveResume.id,
      proposalId: addBulletProp.proposalId,
      userId,
      approvedByUser: true,
    });
    const updatedExp = afterBullet.builder.experience.find((e) => e.id === workRow.id);
    expect(updatedExp?.bullets).toEqual([
      "Built REST APIs in TypeScript",
      "Reduced database query latency by 35% with composite indexes",
    ]);

    // 2. Add a bullet under customSections (Volunteer) using operation: "add" + targetId
    const customBulletProp = await createEditProposalTool({
      resumeId: moveResume.id,
      userId,
      section: "customSections",
      operation: "add",
      targetId: "Volunteer Experience",
      proposedData: { items: ["Coordinated campus hackathon with 120 participants"] },
      explanation: "Add second bullet under Volunteer Experience",
    });
    const afterCustom = await applyResumeEditTool({
      resumeId: moveResume.id,
      proposalId: customBulletProp.proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterCustom.builder.customSections[0].items).toEqual([
      "Mentored first-year students in web development",
      "Coordinated campus hackathon with 120 participants",
    ]);

    // 3. Reorder entire section: move Projects above Work Experience
    const reorderRes = await moveResumeContentTool({
      resumeId: moveResume.id,
      userId,
      sourceSection: "projects",
      destinationSection: "experience",
      relativePosition: "before",
    });
    expect(reorderRes.moved).toBe(true);
    expect(reorderRes.mode).toBe("reorder_section");
    expect(reorderRes.proposals).toHaveLength(1);
    const afterReorder = await applyResumeEditTool({
      resumeId: moveResume.id,
      proposalId: reorderRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    const projIdx = afterReorder.builder.sectionOrder.indexOf("projects");
    const expIdx = afterReorder.builder.sectionOrder.indexOf("experience");
    expect(projIdx).toBeGreaterThan(-1);
    expect(projIdx).toBeLessThan(expIdx);

    // 4. Move an internship ("Software Intern" at StartUp Labs) into Work Experience with sticky Full-time classification
    const moveItemRes = await moveResumeContentTool({
      resumeId: moveResume.id,
      userId,
      sourceSection: "internships",
      sourceTargetId: "Software Intern",
      destinationSection: "experience",
    });
    expect(moveItemRes.moved).toBe(true);
    expect(moveItemRes.mode).toBe("move_item");
    expect(moveItemRes.proposals).toHaveLength(2);
    let latestState = afterReorder;
    for (const p of moveItemRes.proposals) {
      latestState = await applyResumeEditTool({
        resumeId: moveResume.id,
        proposalId: p.proposalId,
        userId,
        approvedByUser: true,
        force: true,
      });
    }
    const movedInternRole = latestState.builder.experience.find((e) => e.company === "StartUp Labs");
    expect(movedInternRole).toBeDefined();
    expect(movedInternRole?.employmentType).toBe("Full-time");

    // 5. Move a single bullet from AI Job Tracker project to Backend Engineer experience
    const moveBulletRes = await moveResumeContentTool({
      resumeId: moveResume.id,
      userId,
      sourceSection: "projects",
      sourceTargetId: "AI Job Tracker",
      destinationSection: "experience",
      destinationTargetId: "CoreStack",
      bulletText: "Redis caching",
    });
    expect(moveBulletRes.moved).toBe(true);
    expect(moveBulletRes.mode).toBe("move_bullet");
    for (const p of moveBulletRes.proposals) {
      latestState = await applyResumeEditTool({
        resumeId: moveResume.id,
        proposalId: p.proposalId,
        userId,
        approvedByUser: true,
        force: true,
      });
    }
    const expAfterBulletMove = latestState.builder.experience.find((e) => e.company === "CoreStack");
    const projAfterBulletMove = latestState.builder.projects.find((p) => p.title === "AI Job Tracker");
    expect(expAfterBulletMove?.bullets).toContain("Indexed 500+ job feeds with Redis caching");
    expect(projAfterBulletMove?.bullets).not.toContain("Indexed 500+ job feeds with Redis caching");

    await db.delete(resumes).where(eq(resumes.id, moveResume.id));
  });

  it("does not leave dangling user messages on failed turns and isolates new/next-day queries from stale prompts", async () => {
    const [chatResume] = await db
      .insert(resumes)
      .values({
        userId,
        name: "Session Isolation Resume",
        template: "modern",
        professionalSummary: "Python & TypeScript engineer.",
        sectionOrder: ["personal", "summary", "experience", "skills", "projects"],
      })
      .returning();

    const [conv] = await db
      .insert(chatConversations)
      .values({ resumeId: chatResume.id, userId, title: "Multi-day Chat" })
      .returning();

    // Seed yesterday's completed pair + two stale orphaned failed user rows
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await db.insert(aiChatMessages).values([
      {
        conversationId: conv.id,
        resumeId: chatResume.id,
        userId,
        role: "user",
        message: "Show me jobs",
        createdAt: new Date(yesterday.getTime() - 2000),
      },
      {
        conversationId: conv.id,
        resumeId: chatResume.id,
        userId,
        role: "assistant",
        message: "Which city should I search in?",
        createdAt: new Date(yesterday.getTime() - 1000),
      },
      {
        conversationId: conv.id,
        resumeId: chatResume.id,
        userId,
        role: "user",
        message: "software engineer",
        createdAt: new Date(yesterday.getTime() - 500),
      },
      {
        conversationId: conv.id,
        resumeId: chatResume.id,
        userId,
        role: "user",
        message: "showw",
        createdAt: yesterday,
      },
    ]);

    // 1. A failed turn must NOT insert a new orphan user message row
    const errModel = new MockLanguageModelV3({
      doStream: async () => {
        throw new Error("Simulated timeout");
      },
    });
    await expect(
      streamAssistantChat({
        resumeId: chatResume.id,
        userId,
        conversationId: conv.id,
        message: "unanswered test query",
        modelOverride: errModel,
        onEvent: () => undefined,
      })
    ).rejects.toThrow("Simulated timeout");

    const rowsAfterFailure = await db
      .select()
      .from(aiChatMessages)
      .where(eq(aiChatMessages.conversationId, conv.id));
    expect(rowsAfterFailure.some((r) => r.message === "unanswered test query")).toBe(false);

    // 2. Sending "hey" strips stale history so the model answers ONLY "hey", never "software engineer"
    let capturedPromptMessages = 0;
    let capturedLastPromptText = "";
    const greetingModel = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        capturedPromptMessages = prompt.filter((p) => p.role !== "system").length;
        const last = prompt[prompt.length - 1];
        capturedLastPromptText = JSON.stringify(last);
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t-1" },
              { type: "text-delta", id: "t-1", delta: "Hi! I'm Rimo. How can I help with your resume today?" },
              { type: "text-end", id: "t-1" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage: {
                  inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 15, text: 15, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    });

    const greetRes = await streamAssistantChat({
      resumeId: chatResume.id,
      userId,
      conversationId: conv.id,
      message: "hey",
      modelOverride: greetingModel,
      onEvent: () => undefined,
    });
    expect(greetRes.message).toMatch(/Rimo/i);
    expect(capturedPromptMessages).toBe(1);
    expect(capturedLastPromptText).not.toContain("software engineer");

    // 3. Follow-up next-day resume question includes yesterday's clean pair + new-day header, excluding orphan "showw"
    let nextDayPromptText = "";
    const atsModel = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        nextDayPromptText = JSON.stringify(prompt);
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t-2" },
              { type: "text-delta", id: "t-2", delta: "Starting fresh today — what would you like to update?" },
              { type: "text-end", id: "t-2" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage: {
                  inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 15, text: 15, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    });
    await streamAssistantChat({
      resumeId: chatResume.id,
      userId,
      conversationId: conv.id,
      message: "What is my summary?",
      modelOverride: atsModel,
      onEvent: () => undefined,
    });
    expect(nextDayPromptText).not.toContain("showw");
    expect(nextDayPromptText).not.toContain("software engineer");

    await db.delete(resumes).where(eq(resumes.id, chatResume.id));
  });

  it("adds, hides, shows, and removes whole standard and custom resume sections", async () => {
    const [secResume] = await db
      .insert(resumes)
      .values({
        userId,
        name: "Section Lifecycle Resume",
        template: "modern",
        sectionOrder: ["personal", "summary", "experience", "education", "skills", "projects"],
        hiddenSections: [],
      })
      .returning();

    await db.insert(projects).values({
      resumeId: secResume.id,
      name: "CloudMonitor",
      technologies: "Go, Docker",
      bulletPoints: ["Built Prometheus exporter"],
      description: "Built Prometheus exporter",
      displayOrder: 0,
    });

    // 1. Add a custom section ("Hackathons") with items
    const addHackRes = await manageResumeSectionTool({
      resumeId: secResume.id,
      userId,
      action: "add",
      sectionName: "Hackathons",
      items: ["Winner — Smart India Hackathon 2025"],
    });
    expect(addHackRes.success).toBe(true);
    expect(addHackRes.proposals).toHaveLength(1);
    const afterHackAdd = await applyResumeEditTool({
      resumeId: secResume.id,
      proposalId: addHackRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterHackAdd.builder.customSections.some((c) => c.title === "Hackathons")).toBe(true);
    expect(afterHackAdd.builder.sectionOrder).toContain(afterHackAdd.builder.customSections[0].id);

    // 2. Add a built-in optional section ("Certifications") without initial items
    const addCertRes = await manageResumeSectionTool({
      resumeId: secResume.id,
      userId,
      action: "add",
      sectionName: "Certifications",
    });
    expect(addCertRes.success).toBe(true);
    const afterCertAdd = await applyResumeEditTool({
      resumeId: secResume.id,
      proposalId: addCertRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterCertAdd.builder.sectionOrder).toContain("certifications");

    // 3. Hide & Show an existing section ("Certifications")
    const hideCertRes = await manageResumeSectionTool({
      resumeId: secResume.id,
      userId,
      action: "hide",
      sectionName: "Certifications",
    });
    const afterHide = await applyResumeEditTool({
      resumeId: secResume.id,
      proposalId: hideCertRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterHide.builder.hiddenSections).toContain("certifications");

    const showCertRes = await manageResumeSectionTool({
      resumeId: secResume.id,
      userId,
      action: "show",
      sectionName: "Certifications",
    });
    const afterShow = await applyResumeEditTool({
      resumeId: secResume.id,
      proposalId: showCertRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterShow.builder.hiddenSections).not.toContain("certifications");

    // 4. Remove the custom section ("Hackathons") and built-in section ("Projects")
    const rmHackRes = await manageResumeSectionTool({
      resumeId: secResume.id,
      userId,
      action: "remove",
      sectionName: "Hackathons",
    });
    expect(rmHackRes.success).toBe(true);
    const afterRmHack = await applyResumeEditTool({
      resumeId: secResume.id,
      proposalId: rmHackRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterRmHack.builder.customSections).toEqual([]);

    const rmProjRes = await manageResumeSectionTool({
      resumeId: secResume.id,
      userId,
      action: "remove",
      sectionName: "Projects",
    });
    expect(rmProjRes.success).toBe(true);
    const afterRmProj = await applyResumeEditTool({
      resumeId: secResume.id,
      proposalId: rmProjRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterRmProj.builder.projects).toEqual([]);
    expect(afterRmProj.builder.sectionOrder).not.toContain("projects");

    await db.delete(resumes).where(eq(resumes.id, secResume.id));
  });

  it("supports swapping two sections, moving a section up/down, and rearranging complete sectionOrder", async () => {
    const [swapResume] = await db
      .insert(resumes)
      .values({
        userId,
        name: "Section Swap Test",
        template: "modern",
        professionalSummary: "Software Engineer",
        sectionOrder: ["personal", "summary", "experience", "skills", "projects"],
      })
      .returning();

    const swapRes = await moveResumeContentTool({
      resumeId: swapResume.id,
      userId,
      sourceSection: "Projects",
      destinationSection: "Work Experience",
      relativePosition: "swap",
    });
    expect(swapRes.moved).toBe(true);
    expect(swapRes.mode).toBe("swap_sections");
    expect(swapRes.proposals).toHaveLength(1);
    expect(swapRes.proposals[0].section).toBe("sectionOrder");
    expect(swapRes.proposals[0].proposedContent).toEqual([
      "personal",
      "summary",
      "projects",
      "skills",
      "experience",
    ]);

    const afterSwap = await applyResumeEditTool({
      resumeId: swapResume.id,
      proposalId: swapRes.proposals[0].proposalId,
      userId,
      approvedByUser: true,
    });
    expect(afterSwap.builder.sectionOrder).toEqual([
      "personal",
      "summary",
      "projects",
      "skills",
      "experience",
    ]);

    const upRes = await moveResumeContentTool({
      resumeId: swapResume.id,
      userId,
      sourceSection: "Skills",
      relativePosition: "up",
    });
    expect(upRes.moved).toBe(true);
    expect(upRes.proposals[0].proposedContent).toEqual([
      "personal",
      "summary",
      "skills",
      "projects",
      "experience",
    ]);

    const rearrangeRes = await moveResumeContentTool({
      resumeId: swapResume.id,
      userId,
      sourceSection: "sectionOrder",
      newSectionOrder: ["personal", "summary", "experience", "projects", "skills"],
    });
    expect(rearrangeRes.moved).toBe(true);
    expect(rearrangeRes.proposals[0].proposedContent).toEqual([
      "personal",
      "summary",
      "experience",
      "projects",
      "skills",
    ]);

    await db.delete(resumes).where(eq(resumes.id, swapResume.id));
  });
});
