import { describe, expect, it } from "vitest";
import {
  ALLOWED_TEMPLATE_IDS,
  ChatRequestSchema,
  JdTailorInputSchema,
  ProposalCreateInputSchema,
  ResumeChatAliasRequestSchema,
  normalizeOperationName,
  normalizeSectionName,
  sanitizeProposedPayload,
} from "./ai-assistant.schemas";
import { isProposalStale, validateProposalMutationInputs } from "./ai-assistant.proposal-validator";

describe("ai-assistant.schemas", () => {
  it("normalizes supported section aliases deterministically", () => {
    expect(normalizeSectionName("personal_information")).toBe("personal");
    expect(normalizeSectionName("Professional Summary")).toBe("summary");
    expect(normalizeSectionName("work_experience")).toBe("experience");
    expect(normalizeSectionName("technicalSkills")).toBe("skills");
    expect(normalizeSectionName("custom_sections")).toBe("customSections");
    expect(normalizeSectionName("template")).toBe("template");
    expect(normalizeSectionName("heading_color")).toBe("theme");
    expect(normalizeSectionName("fonts")).toBe("theme");
    expect(normalizeSectionName("unknown_secret_table")).toBeNull();
  });

  it("normalizes operation aliases deterministically", () => {
    expect(normalizeOperationName("add_item")).toBe("add");
    expect(normalizeOperationName("update_field")).toBe("update");
    expect(normalizeOperationName("delete_item")).toBe("remove");
    expect(normalizeOperationName("set")).toBe("replace");
    expect(normalizeOperationName("drop_table")).toBeNull();
  });

  it("strips disallowed or arbitrary DB keys in sanitizeProposedPayload", () => {
    const sanitized = sanitizeProposedPayload("experience", {
      jobTitle: "Senior Backend Engineer",
      company: "Acme Corp",
      userId: "malicious-override",
      resumeId: "malicious-override",
      bullets: ["Reduced p95 latency by 35%."],
    });

    expect(sanitized).toEqual({
      jobTitle: "Senior Backend Engineer",
      company: "Acme Corp",
      bullets: ["Reduced p95 latency by 35%."],
    });
    expect("userId" in sanitized).toBe(false);
    expect("resumeId" in sanitized).toBe(false);
  });

  it("validates template IDs strictly against the allowlist", () => {
    const valid = sanitizeProposedPayload("template", { templateId: "  REZI-COMPACT  " });
    expect(valid.templateId).toBe("rezi-compact");
    expect(ALLOWED_TEMPLATE_IDS.includes("jakes-resume")).toBe(true);

    expect(() =>
      sanitizeProposedPayload("template", { templateId: "non-existent-template-xyz" })
    ).toThrow(/Unsupported templateId/);

    const themeSanitized = sanitizeProposedPayload("theme", {
      headingColor: "crimson",
      headingFont: "serif",
      fontFamily: "sans-serif",
      userId: "malicious",
      templateId: "should-strip",
    });
    expect(themeSanitized).toEqual({
      headingColor: "#b91c1c",
      headingFont: "Times New Roman",
      fontFamily: "Plus Jakarta Sans",
    });
    expect(() => sanitizeProposedPayload("theme", { headingColor: "not-a-color" })).toThrow(/Unsupported color/);
  });

  it("enforces bounds on chat, proposal, and JD tailor schemas", () => {
    expect(ChatRequestSchema.safeParse({ message: "   " }).success).toBe(false);
    expect(
      ChatRequestSchema.safeParse({
        message: "Add Python and TypeScript to my skills",
        mode: "chat",
      }).success
    ).toBe(true);

    expect(
      ProposalCreateInputSchema.safeParse({
        section: "skills",
        operation: "add",
        proposedData: { skills: ["Python", "TypeScript"] },
        explanation: "Added requested languages",
      }).success
    ).toBe(true);

    expect(
      JdTailorInputSchema.safeParse({
        jobDescription: "Too short",
      }).success
    ).toBe(false);

    expect(
      ResumeChatAliasRequestSchema.safeParse({
        resumeId: "not-a-uuid",
        message: "Improve summary",
      }).success
    ).toBe(false);
    expect(
      ResumeChatAliasRequestSchema.safeParse({
        resumeId: "11111111-1111-4111-8111-111111111111",
        message: "Improve summary",
      }).success
    ).toBe(true);
  });

  it("validates proposal mutations and detects stale proposals accurately", () => {
    const t1 = new Date("2026-11-26T10:00:00.000Z");
    const t2 = new Date("2026-11-26T10:00:05.000Z");

    expect(isProposalStale({ baseVersion: t1.toISOString() }, { updatedAt: t1 })).toBe(false);
    expect(isProposalStale({ baseVersion: t1.toISOString() }, { updatedAt: t2 })).toBe(true);

    expect(() =>
      validateProposalMutationInputs({
        section: "summary",
        operation: "update",
        proposedData: { summary: "Updated summary" },
        explanation: "   ",
      })
    ).toThrow(/explanation/i);

    const valid = validateProposalMutationInputs({
      section: "professional_summary",
      operation: "edit",
      proposedData: { summary: "Focused backend summary", userId: "evil" },
      explanation: "Tightened wording",
    });
    expect(valid.section).toBe("summary");
    expect(valid.operation).toBe("update");
    expect(valid.sanitizedChanges).toEqual({ summary: "Focused backend summary" });
  });

  it("normalizes sectionOrder and sub-bullet fields without dropping valid payloads", () => {
    expect(normalizeSectionName("section_order")).toBe("sectionOrder");
    expect(normalizeSectionName("layout")).toBe("sectionOrder");

    const orderPayload = sanitizeProposedPayload("sectionOrder", {
      order: ["summary", "projects", "experience", "skills"],
    });
    expect(orderPayload).toEqual({
      sectionOrder: ["summary", "projects", "experience", "skills"],
    });

    const expSubBullet = sanitizeProposedPayload("experience", {
      addBullets: ["Reduced API p95 latency by 35%"],
      removeBullets: ["Worked on old endpoint"],
      employmentType: "Full-time",
    });
    expect(expSubBullet).toEqual({
      addBullets: ["Reduced API p95 latency by 35%"],
      removeBullets: ["Worked on old endpoint"],
      employmentType: "Full-time",
    });

    const customItemsPayload = sanitizeProposedPayload("customSections", {
      addItems: ["Published IEEE paper on distributed tracing"],
    });
    expect(customItemsPayload).toEqual({
      addItems: ["Published IEEE paper on distributed tracing"],
    });

    const swapPayload = sanitizeProposedPayload("sectionOrder", {
      swapSections: [" Projects ", "Work Experience"],
    });
    expect(swapPayload).toEqual({
      swapSections: ["Projects", "Work Experience"],
    });

    expect(() =>
      sanitizeProposedPayload("sectionOrder", { swapSections: ["Projects"] })
    ).toThrow(/exactly two section names/i);
  });
});
