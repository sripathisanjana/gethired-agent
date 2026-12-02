import { z } from "zod";

export const SUPPORTED_SECTIONS = [
  "personal",
  "summary",
  "skills",
  "experience",
  "internships",
  "education",
  "projects",
  "certifications",
  "languages",
  "achievements",
  "publications",
  "volunteer",
  "leadership",
  "interests",
  "references",
  "customSections",
  "sectionOrder",
  "template",
  "theme",
] as const;

export type SupportedSection = (typeof SUPPORTED_SECTIONS)[number];

export const SUPPORTED_OPERATIONS = ["add", "update", "remove", "replace"] as const;
export type SupportedOperation = (typeof SUPPORTED_OPERATIONS)[number];

export const ALLOWED_TEMPLATE_IDS = [
  "ms-word",
  "google-docs-spearmint",
  "rezi-compact",
  "novoresume",
  "resume-io",
  "zety",
  "enhancv",
  "kickresume",
  "jakes-resume",
  "canva-clean",
  "adobe-express",
  "venngage",
  "resume-genius",
  "visme",
  "figma-portfolio",
  "creative-market",
  "reactive-resume",
  "flowcv",
  "myperfectresume-timeline",
  "livecareer-compact",
  "modern",
  "professional",
  "minimal",
  "creative",
  "executive",
  "classic",
  "ats",
  "ats-modern",
] as const;

export const ALLOWED_SECTION_FIELDS: Record<SupportedSection, readonly string[]> = {
  personal: ["fullName", "jobTitle", "email", "phone", "location", "website", "linkedin", "github"],
  summary: ["summary", "wholeSection"],
  skills: ["skills", "name", "category", "groupName", "add", "remove", "groups", "wholeSection"],
  experience: ["jobTitle", "company", "location", "startDate", "endDate", "isCurrent", "employmentType", "description", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "wholeSection"],
  internships: ["jobTitle", "company", "location", "startDate", "endDate", "isCurrent", "description", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "wholeSection"],
  education: ["institution", "degree", "fieldOfStudy", "startDate", "endDate", "isCurrent", "details", "addDetails", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "wholeSection"],
  projects: ["title", "role", "link", "startDate", "endDate", "isOngoing", "description", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "technologies", "wholeSection"],
  certifications: ["name", "issuer", "date", "link", "wholeSection"],
  languages: ["language", "proficiency", "wholeSection"],
  achievements: ["title", "date", "description", "wholeSection"],
  publications: ["title", "content", "items", "addItems", "removeItems", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "wholeSection"],
  volunteer: ["title", "content", "items", "addItems", "removeItems", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "wholeSection"],
  leadership: ["title", "content", "items", "addItems", "removeItems", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "wholeSection"],
  interests: ["interests", "wholeSection"],
  references: ["name", "jobTitle", "company", "email", "phone", "wholeSection"],
  customSections: ["id", "title", "content", "items", "addItems", "removeItems", "bullets", "addBullets", "appendBullets", "newBullet", "removeBullets", "bulletIndex", "wholeSection"],
  sectionOrder: ["order", "sectionOrder", "sections", "swapSections", "addSection", "removeSection", "hideSection", "showSection", "hiddenSections", "position", "anchorSection"],
  template: ["templateId"],
  theme: [
    "primaryColor",
    "accentColor",
    "headingColor",
    "nameColor",
    "textColor",
    "fontFamily",
    "headingFont",
    "bodyFont",
    "font",
    "color",
    "fontSize",
    "lineHeight",
    "sectionSpacing",
    "margin",
  ],
};

const SECTION_ALIASES: Record<string, SupportedSection> = {
  personal: "personal",
  personalinfo: "personal",
  personal_information: "personal",
  contact: "personal",
  summary: "summary",
  professionalsummary: "summary",
  professional_summary: "summary",
  aboutme: "summary",
  skills: "skills",
  technicalskills: "skills",
  experience: "experience",
  experiences: "experience",
  workexperience: "experience",
  work_experience: "experience",
  professional_experience: "experience",
  internships: "internships",
  internship: "internships",
  internship_experience: "internships",
  education: "education",
  projects: "projects",
  project: "projects",
  certifications: "certifications",
  certification: "certifications",
  languages: "languages",
  language: "languages",
  achievements: "achievements",
  achievement: "achievements",
  publications: "publications",
  publication: "publications",
  volunteer: "volunteer",
  volunteerexperience: "volunteer",
  volunteer_experience: "volunteer",
  leadership: "leadership",
  interests: "interests",
  interest: "interests",
  references: "references",
  customsections: "customSections",
  custom_sections: "customSections",
  custom: "customSections",
  sectionorder: "sectionOrder",
  section_order: "sectionOrder",
  order: "sectionOrder",
  layout: "sectionOrder",
  sections: "sectionOrder",
  template: "template",
  theme: "theme",
  style: "theme",
  styles: "theme",
  styling: "theme",
  appearance: "theme",
  design: "theme",
  color: "theme",
  colors: "theme",
  headingcolor: "theme",
  heading_color: "theme",
  headings: "theme",
  font: "theme",
  fonts: "theme",
  typography: "theme",
  formatting: "theme",
};

const NAMED_COLORS: Record<string, string> = {
  black: "#0f172a",
  charcoal: "#1e293b",
  slate: "#334155",
  gray: "#475569",
  grey: "#475569",
  blue: "#2563eb",
  sky: "#0284c7",
  "sky blue": "#0284c7",
  navy: "#1e3a8a",
  "dark blue": "#1e3a8a",
  royalblue: "#1d4ed8",
  "royal blue": "#1d4ed8",
  indigo: "#4338ca",
  purple: "#7c3aed",
  violet: "#6d28d9",
  red: "#dc2626",
  crimson: "#b91c1c",
  burgundy: "#881337",
  maroon: "#7f1d1d",
  rose: "#be123c",
  pink: "#db2777",
  emerald: "#059669",
  green: "#15803d",
  "dark green": "#166534",
  "forest green": "#14532d",
  teal: "#0d9488",
  cyan: "#0891b2",
  orange: "#ea580c",
  amber: "#d97706",
  gold: "#b45309",
  brown: "#78350f",
};

export function normalizeColorValue(input: unknown): string {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error(`Unsupported color "${String(input)}".`);
  }
  const raw = input.trim();
  const lower = raw.toLowerCase();
  if (NAMED_COLORS[lower]) {
    return NAMED_COLORS[lower];
  }
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    const [, r, g, b] = raw;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^#[0-9a-f]{6}$/i.test(raw)) {
    return raw.toLowerCase();
  }
  throw new Error(`Unsupported color "${input}". Use a valid hex code (e.g. #1e3a8a) or standard color name.`);
}

export function normalizeFontValue(input: unknown): string {
  if (typeof input !== "string" || !input.trim() || input.trim().length > 60) {
    throw new Error(`Unsupported font "${String(input)}".`);
  }
  const raw = input.trim();
  const lower = raw.toLowerCase();
  if (lower === "sans" || lower === "sans-serif" || lower === "sans serif" || lower === "clean") {
    return "Plus Jakarta Sans";
  }
  if (lower === "serif" || lower === "classic") {
    return "Times New Roman";
  }
  if (lower === "mono" || lower === "monospace" || lower === "code") {
    return "Courier";
  }
  return raw;
}

export function normalizeThemePayload(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (raw.color !== undefined) {
    const hex = normalizeColorValue(raw.color);
    out.primaryColor = hex;
    out.headingColor = hex;
  }
  if (raw.accentColor !== undefined) {
    out.primaryColor = normalizeColorValue(raw.accentColor);
  }
  if (raw.primaryColor !== undefined) {
    out.primaryColor = normalizeColorValue(raw.primaryColor);
  }
  if (raw.headingColor !== undefined) {
    out.headingColor = normalizeColorValue(raw.headingColor);
  }
  if (raw.nameColor !== undefined) {
    out.nameColor = normalizeColorValue(raw.nameColor);
  }
  if (raw.textColor !== undefined) {
    out.textColor = normalizeColorValue(raw.textColor);
  }
  if (raw.font !== undefined) {
    out.fontFamily = normalizeFontValue(raw.font);
  }
  if (raw.bodyFont !== undefined) {
    out.fontFamily = normalizeFontValue(raw.bodyFont);
  }
  if (raw.fontFamily !== undefined) {
    out.fontFamily = normalizeFontValue(raw.fontFamily);
  }
  if (raw.headingFont !== undefined) {
    out.headingFont = normalizeFontValue(raw.headingFont);
  }
  if (raw.fontSize !== undefined && Number.isFinite(Number(raw.fontSize))) {
    out.fontSize = Math.min(12.5, Math.max(8.5, Number(raw.fontSize)));
  }
  if (raw.lineHeight !== undefined && Number.isFinite(Number(raw.lineHeight))) {
    out.lineHeight = Math.min(1.65, Math.max(1.15, Number(raw.lineHeight)));
  }
  if (raw.sectionSpacing !== undefined && Number.isFinite(Number(raw.sectionSpacing))) {
    out.sectionSpacing = Math.min(24, Math.max(6, Number(raw.sectionSpacing)));
  }
  if (raw.margin !== undefined && Number.isFinite(Number(raw.margin))) {
    out.margin = Math.min(48, Math.max(18, Number(raw.margin)));
  }
  return out;
}

export function normalizeSectionName(input: string): SupportedSection | null {
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, "");
  if (SECTION_ALIASES[key]) return SECTION_ALIASES[key];
  const snake = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (SECTION_ALIASES[snake]) return SECTION_ALIASES[snake];
  const exact = SUPPORTED_SECTIONS.find((s) => s.toLowerCase() === input.trim().toLowerCase());
  return exact ?? null;
}

export function normalizeOperationName(input: string): SupportedOperation | null {
  const lower = input.trim().toLowerCase();
  if (lower === "add" || lower === "add_item" || lower === "create") return "add";
  if (lower === "update" || lower === "update_item" || lower === "update_field" || lower === "edit") return "update";
  if (lower === "remove" || lower === "delete" || lower === "delete_item") return "remove";
  if (lower === "replace" || lower === "set") return "replace";
  return null;
}

export const UuidParamSchema = z.string().uuid("Must be a valid UUID.");

export const ChatRequestSchema = z.object({
  message: z.string().trim().min(1, "Message is required.").max(4000, "Message must be under 4000 characters."),
  conversationId: z.string().uuid().optional(),
  jobDescription: z.string().max(20000).optional(),
  mode: z.enum(["chat", "tailor"]).optional(),
});

export const ResumeChatAliasRequestSchema = ChatRequestSchema.extend({
  resumeId: z.string().uuid("Resume ID must be a valid UUID."),
});

export const AliasProposalActionBodySchema = z.object({
  resumeId: z.string().uuid("Resume ID must be a valid UUID.").optional(),
  force: z.boolean().optional(),
  reason: z.string().max(500).optional(),
});

export const ProposalCreateInputSchema = z.object({
  section: z.enum(SUPPORTED_SECTIONS),
  operation: z.enum(SUPPORTED_OPERATIONS),
  targetId: z.string().max(120).nullable().optional(),
  proposedData: z.record(z.string(), z.unknown()),
  explanation: z.string().trim().min(1).max(1500),
  conversationId: z.string().uuid().optional(),
});

export const StoredProposalSchema = z.object({
  proposalId: z.string().uuid(),
  resumeId: z.string().uuid(),
  userId: z.string().uuid(),
  conversationId: z.string().uuid().nullable().optional(),
  section: z.enum(SUPPORTED_SECTIONS),
  operation: z.enum(SUPPORTED_OPERATIONS),
  targetId: z.string().nullable().optional(),
  existingContent: z.unknown(),
  proposedContent: z.unknown(),
  changes: z.record(z.string(), z.unknown()),
  explanation: z.string(),
  status: z.enum(["pending", "applied", "rejected"]),
  baseVersion: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type StoredProposal = z.infer<typeof StoredProposalSchema>;

export const ApplyProposalBodySchema = z.object({
  force: z.boolean().optional(),
});

export const RejectProposalBodySchema = z.object({
  reason: z.string().max(500).optional(),
});

export const JdTailorInputSchema = z.object({
  jobDescription: z.string().trim().min(30, "Job description must be at least 30 characters.").max(20000),
  targetRole: z.string().trim().max(200).optional(),
  conversationId: z.string().uuid().optional(),
});

export const CreateVersionBodySchema = z.object({
  label: z.string().trim().min(1).max(255),
  changeDescription: z.string().trim().max(1000).optional(),
});

export function sanitizeProposedPayload(
  section: SupportedSection,
  rawPayload: Record<string, unknown>
): Record<string, unknown> {
  const allowed = new Set(ALLOWED_SECTION_FIELDS[section]);
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawPayload || {})) {
    if (allowed.has(key)) {
      cleaned[key] = value;
    }
  }
  if (section === "template" && typeof cleaned.templateId === "string") {
    const candidate = cleaned.templateId.trim().toLowerCase();
    if (!ALLOWED_TEMPLATE_IDS.includes(candidate as (typeof ALLOWED_TEMPLATE_IDS)[number])) {
      throw new Error(`Unsupported templateId "${cleaned.templateId}".`);
    }
    cleaned.templateId = candidate;
  }
  if (section === "theme") {
    return normalizeThemePayload(cleaned);
  }
  if (section === "sectionOrder") {
    const rawSwap = cleaned.swapSections;
    if (Array.isArray(rawSwap)) {
      const pair = rawSwap.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
      if (pair.length !== 2) {
        throw new Error("swapSections must contain exactly two section names.");
      }
      cleaned.swapSections = pair;
    }
    const rawOrder = cleaned.sectionOrder ?? cleaned.order ?? cleaned.sections;
    if (Array.isArray(rawOrder)) {
      const normalized = rawOrder
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean);
      if (normalized.length === 0) {
        throw new Error("sectionOrder must contain at least one section name.");
      }
      return cleaned.swapSections
        ? { sectionOrder: normalized, swapSections: cleaned.swapSections }
        : { sectionOrder: normalized };
    }
  }
  return cleaned;
}
