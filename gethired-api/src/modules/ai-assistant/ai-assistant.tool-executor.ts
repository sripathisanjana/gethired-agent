import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiResumeProposals, jobDescriptions, jobMatches, resumeVersions } from "@/db/schema";
import {
  applyResumeMutationAndVersion,
  computeProposedPreview,
  extractSectionSnapshot,
  restoreResumeVersionById,
} from "@/services/resume-mutator";
import {
  getResumeSnapshot,
  isInternshipEntry,
  snapshotToBuilderResume,
  type BuilderResumePayload,
} from "@/services/resume-snapshot";
import {
  normalizeSectionName,
  sanitizeProposedPayload,
  type StoredProposal,
  type SupportedOperation,
  type SupportedSection,
} from "./ai-assistant.schemas";
import {
  assertProposalPendingAndFresh,
  assertResumeOwnership,
  findAndVerifyProposalOwnership,
  validateProposalMutationInputs,
} from "./ai-assistant.proposal-validator";

export function mapProposalRow(row: typeof aiResumeProposals.$inferSelect): StoredProposal {
  return {
    proposalId: row.id,
    resumeId: row.resumeId,
    userId: row.userId,
    conversationId: row.conversationId ?? null,
    section: row.section as SupportedSection,
    operation: row.operation as SupportedOperation,
    targetId: row.targetId ?? null,
    existingContent: row.beforeData ?? null,
    proposedContent: (row.proposedChanges as Record<string, unknown>)?.__preview ?? row.proposedChanges,
    changes: (row.proposedChanges as Record<string, unknown>) || {},
    explanation: row.explanation,
    status: row.status as "pending" | "applied" | "rejected",
    baseVersion: row.baseVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getResumeTool(resumeId: string, userId: string) {
  const owned = await assertResumeOwnership(resumeId, userId);
  const snapshot = await getResumeSnapshot(resumeId);
  if (!snapshot) throw new Error("RESUME_NOT_FOUND");
  const builder = snapshotToBuilderResume(snapshot);
  const latestVersions = await db
    .select({ id: resumeVersions.id, versionNumber: resumeVersions.versionNumber, label: resumeVersions.label })
    .from(resumeVersions)
    .where(eq(resumeVersions.resumeId, resumeId))
    .orderBy(desc(resumeVersions.versionNumber))
    .limit(1);

  return {
    resume: builder,
    metadata: {
      resumeId: owned.id,
      title: owned.name,
      targetRole: owned.targetRole,
      templateId: owned.template,
      experienceLevel: owned.experienceLevel,
      sourceType: snapshot.latestUpload ? "uploaded" : "built",
      uploadedFileName: snapshot.latestUpload?.originalName ?? null,
      uploadedExtractedText: snapshot.latestUpload?.extractedText ?? null,
      atsScore: owned.atsScore,
      updatedAt: owned.updatedAt.toISOString(),
      latestVersion: latestVersions[0] ?? null,
    },
  };
}

export async function getResumeSectionTool(resumeId: string, userId: string, sectionName: string) {
  const normalized = normalizeSectionName(sectionName);
  if (!normalized) {
    throw new Error(`Unsupported resume section "${sectionName}".`);
  }
  const { resume } = await getResumeTool(resumeId, userId);
  return {
    section: normalized,
    data: extractSectionSnapshot(resume, normalized),
  };
}

export async function proposeResumeEditTool(input: {
  resumeId: string;
  userId: string;
  conversationId?: string | null;
  section: string;
  operation: string;
  targetId?: string | null;
  proposedData: Record<string, unknown>;
  explanation: string;
}): Promise<StoredProposal> {
  const owned = await assertResumeOwnership(input.resumeId, input.userId);
  const { section, operation, sanitizedChanges, explanation } = validateProposalMutationInputs({
    section: input.section,
    operation: input.operation,
    proposedData: input.proposedData,
    explanation: input.explanation,
  });

  // Never allow `replace` on skills to wipe other existing skills when adding or updating a category
  const effectiveOperation =
    section === "skills" && operation === "replace" && !Array.isArray(sanitizedChanges.remove)
      ? "add"
      : operation;

  const snapshot = await getResumeSnapshot(input.resumeId);
  if (!snapshot) throw new Error("RESUME_NOT_FOUND");
  const builder = snapshotToBuilderResume(snapshot);

  const { existingContent, proposedContent } = computeProposedPreview(
    builder,
    section,
    effectiveOperation,
    input.targetId ?? null,
    sanitizedChanges
  );

  const baseVersion = owned.updatedAt.toISOString();
  const [inserted] = await db
    .insert(aiResumeProposals)
    .values({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId ?? null,
      section,
      operation: effectiveOperation,
      targetId: input.targetId ?? null,
      beforeData: existingContent as unknown,
      proposedChanges: { ...sanitizedChanges, __preview: proposedContent },
      explanation,
      status: "pending",
      baseVersion,
    })
    .returning();

  return mapProposalRow(inserted);
}

export const createEditProposalTool = proposeResumeEditTool;

export async function getPendingProposalsTool(resumeId: string, userId: string): Promise<StoredProposal[]> {
  await assertResumeOwnership(resumeId, userId);

  const rows = await db
    .select()
    .from(aiResumeProposals)
    .where(
      and(
        eq(aiResumeProposals.resumeId, resumeId),
        eq(aiResumeProposals.userId, userId),
        eq(aiResumeProposals.status, "pending")
      )
    )
    .orderBy(desc(aiResumeProposals.createdAt));

  return rows.map(mapProposalRow);
}

export async function getProposalTool(
  resumeId: string,
  proposalId: string,
  userId: string
): Promise<StoredProposal | null> {
  await assertResumeOwnership(resumeId, userId);

  const [row] = await db
    .select()
    .from(aiResumeProposals)
    .where(
      and(
        eq(aiResumeProposals.id, proposalId),
        eq(aiResumeProposals.resumeId, resumeId),
        eq(aiResumeProposals.userId, userId)
      )
    )
    .limit(1);

  return row ? mapProposalRow(row) : null;
}

export async function applyResumeEditTool(input: {
  proposalId: string;
  userId: string;
  resumeId?: string;
  force?: boolean;
  approvedByUser?: boolean;
}) {
  if (!input.approvedByUser) {
    throw new Error("DIRECT_AI_APPLY_FORBIDDEN");
  }

  const { proposalRow, ownedResume } = await findAndVerifyProposalOwnership({
    proposalId: input.proposalId,
    userId: input.userId,
    expectedResumeId: input.resumeId,
  });

  assertProposalPendingAndFresh(proposalRow, ownedResume, {
    checkStale: true,
    force: input.force,
  });

  const targetResumeId = ownedResume.id;
  const section = proposalRow.section as SupportedSection;
  const operation = proposalRow.operation as SupportedOperation;
  const rawChanges = (proposalRow.proposedChanges || {}) as Record<string, unknown>;
  const { __preview: _ignored, ...cleanChanges } = rawChanges;
  const sanitized = sanitizeProposedPayload(section, cleanChanges);

  // Ensure an initial Version 1 snapshot exists if none existed before first AI edit
  const existingVersions = await db
    .select({ id: resumeVersions.id })
    .from(resumeVersions)
    .where(eq(resumeVersions.resumeId, targetResumeId))
    .limit(1);
  if (existingVersions.length === 0) {
    const preSnapshot = await getResumeSnapshot(targetResumeId);
    if (preSnapshot) {
      await db.insert(resumeVersions).values({
        resumeId: targetResumeId,
        versionNumber: 1,
        label: "Original resume",
        changeDescription: "Baseline snapshot created before AI modification.",
        snapshot: JSON.stringify({ snapshot: preSnapshot, builder: snapshotToBuilderResume(preSnapshot) }),
        createdBy: input.userId,
      });
    }
  }

  const mutated = await applyResumeMutationAndVersion({
    resumeId: targetResumeId,
    userId: input.userId,
    section,
    operation,
    targetId: proposalRow.targetId,
    changes: sanitized,
    explanation: proposalRow.explanation,
  });

  const [updatedProposal] = await db
    .update(aiResumeProposals)
    .set({ status: "applied", updatedAt: new Date() })
    .where(eq(aiResumeProposals.id, proposalRow.id))
    .returning();

  return {
    proposal: mapProposalRow(updatedProposal),
    resume: mutated.builder,
    version: {
      id: mutated.version.id,
      versionNumber: mutated.version.versionNumber,
      label: mutated.version.label,
      changeDescription: mutated.version.changeDescription,
      createdAt: mutated.version.createdAt.toISOString(),
    },
  };
}

export const applyApprovedEditTool = applyResumeEditTool;

export async function rejectResumeEditTool(input: {
  proposalId: string;
  userId: string;
  resumeId?: string;
}) {
  const { proposalRow, ownedResume } = await findAndVerifyProposalOwnership({
    proposalId: input.proposalId,
    userId: input.userId,
    expectedResumeId: input.resumeId,
  });

  assertProposalPendingAndFresh(proposalRow, ownedResume, { checkStale: false });

  const [updated] = await db
    .update(aiResumeProposals)
    .set({ status: "rejected", updatedAt: new Date() })
    .where(eq(aiResumeProposals.id, proposalRow.id))
    .returning();

  return { proposal: mapProposalRow(updated) };
}

export const declineEditProposalTool = rejectResumeEditTool;

export async function generateResumePDFTool(resumeId: string, userId: string) {
  const { resume, metadata } = await getResumeTool(resumeId, userId);
  return {
    engine: "@react-pdf/renderer",
    templateId: resume.templateId,
    theme: resume.theme,
    sectionOrder: resume.sectionOrder,
    hiddenSections: resume.hiddenSections,
    sectionTitles: resume.sectionTitles,
    resume,
    metadata,
    readyForClientPdfExport: true,
  };
}

export async function undoResumeEditTool(input: {
  resumeId: string;
  userId: string;
  versionId?: string;
}) {
  await assertResumeOwnership(input.resumeId, input.userId);

  const versions = await db
    .select()
    .from(resumeVersions)
    .where(eq(resumeVersions.resumeId, input.resumeId))
    .orderBy(desc(resumeVersions.versionNumber))
    .limit(10);

  if (versions.length === 0) {
    throw new Error("NO_VERSIONS_AVAILABLE");
  }

  const targetVersionId =
    input.versionId ?? (versions.length >= 2 ? versions[1].id : versions[0].id);

  const restored = await restoreResumeVersionById({
    resumeId: input.resumeId,
    versionId: targetVersionId,
    userId: input.userId,
  });

  if (!restored) throw new Error("VERSION_NOT_FOUND");
  return {
    restoredVersion: {
      id: restored.version.id,
      versionNumber: restored.version.versionNumber,
      label: restored.version.label,
      changeDescription: restored.version.changeDescription,
      createdAt: restored.version.createdAt.toISOString(),
    },
    resume: restored.builder,
  };
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "you", "your", "our", "are", "this", "that", "from", "will", "have",
  "has", "all", "not", "but", "can", "who", "what", "when", "where", "how", "more", "years", "year",
  "experience", "work", "working", "team", "teams", "role", "ability", "strong", "using", "build",
  "building", "skills", "required", "preferred", "must", "should", "good", "excellent",
]);

const TECH_TERMS = [
  "TypeScript", "JavaScript", "Python", "Java", "Go", "Rust", "SQL", "PostgreSQL", "MySQL",
  "MongoDB", "Redis", "Node.js", "Express", "Next.js", "React", "Docker", "Kubernetes", "AWS",
  "GCP", "Azure", "GraphQL", "REST", "REST API", "Microservices", "CI/CD", "Git", "Linux",
  "FastAPI", "Django", "Spring Boot", "Tailwind CSS", "Prisma", "Drizzle", "Vitest", "Jest",
  "Playwright", "System Design", "Distributed Systems", "Kafka", "RabbitMQ", "Terraform",
];

export async function analyzeJobDescriptionTool(input: {
  resumeId: string;
  userId: string;
  jobDescription: string;
  targetRole?: string;
}) {
  const { resume } = await getResumeTool(input.resumeId, input.userId);
  const jdLower = input.jobDescription.toLowerCase();

  const resumeCorpus = JSON.stringify({
    personal: resume.personal,
    summary: resume.summary,
    skills: resume.skills,
    experience: resume.experience,
    projects: resume.projects,
    certifications: resume.certifications,
    education: resume.education,
  }).toLowerCase();

  const jdKeywords = new Set<string>();
  for (const term of TECH_TERMS) {
    if (jdLower.includes(term.toLowerCase())) {
      jdKeywords.add(term);
    }
  }
  const tokens = input.jobDescription.match(/\b[A-Za-z][A-Za-z0-9+.#/-]{2,24}\b/g) || [];
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (!STOP_WORDS.has(lower) && jdKeywords.size < 30 && /^[A-Z]|[/+.#]/.test(token)) {
      jdKeywords.add(token);
    }
  }

  const allKeywords = Array.from(jdKeywords);
  const matchedKeywords = allKeywords.filter((kw) => resumeCorpus.includes(kw.toLowerCase()));
  const missingKeywords = allKeywords.filter((kw) => !resumeCorpus.includes(kw.toLowerCase()));

  const matchScore =
    allKeywords.length > 0 ? Math.round((matchedKeywords.length / allKeywords.length) * 100) : 50;

  const [savedJd] = await db
    .insert(jobDescriptions)
    .values({
      resumeId: input.resumeId,
      title: input.targetRole || "Target Job Description",
      content: input.jobDescription,
    })
    .returning();

  await db.insert(jobMatches).values({
    resumeId: input.resumeId,
    jobDescriptionId: savedJd.id,
    overallMatchScore: matchScore,
    matchingSkills: matchedKeywords,
    missingSkills: missingKeywords,
    suggestions: missingKeywords
      .slice(0, 8)
      .map(
        (kw) =>
          `If you genuinely have hands-on experience with ${kw}, consider adding it manually to your Skills or relevant project bullets.`
      ),
  });

  const relevantExperience = resume.experience.filter((exp) =>
    matchedKeywords.some((kw) => JSON.stringify(exp).toLowerCase().includes(kw.toLowerCase()))
  );

  return {
    jobDescriptionId: savedJd.id,
    matchScore,
    matchedKeywords,
    missingKeywords,
    relevantExperienceIds: relevantExperience.map((e) => e.id),
    manualSkillRecommendations: missingKeywords.slice(0, 10),
    guidance:
      "Missing keywords are surfaced for manual review only. We never invent skills or experience you do not possess.",
  };
}

export type ExperienceLevel = "fresher" | "entry" | "experienced" | "senior";

export const ATS_SECTION_WEIGHTS: Record<
  ExperienceLevel,
  {
    contact: number;
    summary: number;
    education: number;
    skills: number;
    projects: number;
    internship: number;
    work: number;
    certificates: number;
  }
> = {
  fresher: { contact: 6, summary: 8, education: 18, skills: 22, projects: 24, internship: 14, work: 0, certificates: 8 },
  entry: { contact: 5, summary: 7, education: 16, skills: 20, projects: 17, internship: 14, work: 14, certificates: 7 },
  experienced: { contact: 4, summary: 10, education: 10, skills: 20, projects: 8, internship: 0, work: 42, certificates: 6 },
  senior: { contact: 3, summary: 12, education: 8, skills: 17, projects: 5, internship: 0, work: 50, certificates: 5 },
};

export interface AtsCategoryBreakdown {
  category: string;
  score: number;
  maxScore: number;
  status: "strong" | "ok" | "needs_work";
  detail: string;
}

export interface BaselineAtsScoreResult {
  score: number;
  maxScore: number;
  grade: string;
  experienceLevel: ExperienceLevel;
  weightsApplied: (typeof ATS_SECTION_WEIGHTS)[ExperienceLevel];
  isJobSpecific: false;
  templateId: string;
  breakdown: AtsCategoryBreakdown[];
  strengths: string[];
  improvements: string[];
  note: string;
}

const STRONG_ACTION_VERB_REGEX =
  /^(accelerated|achieved|architected|automated|built|configured|created|decreased|delivered|deployed|designed|developed|directed|drove|engineered|enhanced|established|executed|expanded|generated|implemented|improved|increased|integrated|launched|led|maintained|managed|migrated|monitored|optimized|orchestrated|owned|pioneered|reduced|refactored|scaled|shipped|spearheaded|streamlined|transformed)\b/i;

const QUANTIFIED_METRIC_REGEX =
  /(\d+%|\$\s*\d|\b\d+(?:\.\d+)?\s*(?:x|k|m|b|ms|s|sec|mins?|hrs?|hours?|days?|users?|requests?|services?|servers?|nodes?|dashboards?|alerts?|pipelines?)\b|\b\d+\+)/i;

function parseMonthYearToMonths(raw?: string, isCurrent?: boolean): number | null {
  if (isCurrent) {
    const now = new Date();
    return now.getFullYear() * 12 + now.getMonth();
  }
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  if (/^(present|current|ongoing|now)$/i.test(trimmed)) {
    const now = new Date();
    return now.getFullYear() * 12 + now.getMonth();
  }
  const isoMatch = trimmed.match(/^(\d{4})(?:-(\d{1,2}))?/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = isoMatch[2] ? Math.min(12, Math.max(1, Number(isoMatch[2]))) - 1 : 0;
    return year * 12 + month;
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.getFullYear() * 12 + parsed.getMonth();
  }
  return null;
}

function extractMentionedYears(text: string): number {
  let maxYears = 0;
  const matches = text.matchAll(/\b(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi);
  for (const m of matches) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > maxYears && n <= 45) maxYears = n;
  }
  return maxYears;
}

export function resolveAtsExperienceLevel(
  resume: BuilderResumePayload,
  requestedLevel?: ExperienceLevel
): ExperienceLevel {
  if (requestedLevel) return requestedLevel;
  if (
    resume.experienceLevel === "fresher" ||
    resume.experienceLevel === "experienced" ||
    resume.experienceLevel === "senior"
  ) {
    return resume.experienceLevel;
  }

  const workEntries = (resume.experience || []).filter((e) => !isInternshipEntry(e));
  if (workEntries.length === 0) {
    return "fresher";
  }

  let totalMonths = 0;
  for (const entry of workEntries) {
    const start = parseMonthYearToMonths(entry.startDate, false);
    const end = parseMonthYearToMonths(entry.endDate, entry.isCurrent);
    if (start !== null && end !== null && end >= start) {
      totalMonths += Math.max(1, end - start);
    }
  }
  const summaryYears = extractMentionedYears(`${resume.personal.jobTitle || ""} ${resume.summary || ""}`);
  const effectiveYears = Math.max(totalMonths / 12, summaryYears);
  const titleText = `${resume.personal.jobTitle || ""} ${workEntries.map((w) => w.jobTitle).join(" ")}`;
  const hasSeniorTitle = /\b(senior|sr\.?|staff|principal|architect|director|vp|head)\b/i.test(titleText);

  if (effectiveYears >= 6 || (hasSeniorTitle && effectiveYears >= 3)) {
    return "senior";
  }
  if (effectiveYears >= 2 || workEntries.length >= 2) {
    return "experienced";
  }
  return "entry";
}

function scaleSectionPoints(ratio: number, maxWeight: number): number {
  if (maxWeight <= 0) return 0;
  const clamped = Math.max(0, Math.min(1, ratio));
  return Math.max(0, Math.min(maxWeight, Math.round(clamped * maxWeight)));
}

function toBreakdownStatus(score: number, maxScore: number): "strong" | "ok" | "needs_work" {
  if (maxScore <= 0) return "strong";
  const pct = score / maxScore;
  if (pct >= 0.8) return "strong";
  if (pct >= 0.5) return "ok";
  return "needs_work";
}

function extractEntryLines(entries: BuilderResumePayload["experience"]): string[] {
  return entries.flatMap((e) => {
    if (Array.isArray(e.bullets) && e.bullets.some((b) => b.trim())) {
      return e.bullets.map((b) => b.trim()).filter(Boolean);
    }
    return (e.description || "")
      .split(/\r?\n|•/)
      .map((b) => b.trim())
      .filter(Boolean);
  });
}

export function computeBaselineAtsScore(
  resume: BuilderResumePayload,
  requestedLevel?: ExperienceLevel
): BaselineAtsScoreResult {
  const experienceLevel = resolveAtsExperienceLevel(resume, requestedLevel);
  const weights = ATS_SECTION_WEIGHTS[experienceLevel];
  const strengths: string[] = [];
  const improvements: string[] = [];

  // 1. Contact
  let contactRatio = 0;
  const missingContact: string[] = [];
  if (resume.personal.fullName?.trim()) contactRatio += 0.2;
  else missingContact.push("full name");
  if (resume.personal.jobTitle?.trim()) contactRatio += 0.25;
  else missingContact.push("target job title");
  if (resume.personal.email?.trim()) contactRatio += 0.25;
  else missingContact.push("email");
  if (resume.personal.phone?.trim()) contactRatio += 0.15;
  else missingContact.push("phone number");
  if (resume.personal.linkedin?.trim() || resume.personal.github?.trim() || resume.personal.website?.trim()) {
    contactRatio += 0.1;
  } else {
    missingContact.push("LinkedIn/GitHub/portfolio link");
  }
  if (resume.personal.location?.trim()) contactRatio += 0.05;
  const contactScore = scaleSectionPoints(contactRatio, weights.contact);
  if (contactRatio >= 0.85) strengths.push("Complete contact header with links for recruiter & ATS parsing");
  else if (missingContact.length > 0) improvements.push(`Add missing Contact info: ${missingContact.join(", ")}.`);

  // 2. Summary
  const trimmedSummary = (resume.summary || "").trim();
  const summaryWords = trimmedSummary ? trimmedSummary.split(/\s+/).filter(Boolean).length : 0;
  const flatSkills = Array.from(
    new Set(
      (resume.skills || [])
        .flatMap((g) => (g.skills || []).map((s) => s.trim()))
        .filter(Boolean)
    )
  );
  const summaryLower = trimmedSummary.toLowerCase();
  const matchedSummarySkills = flatSkills.filter((s) => summaryLower.includes(s.toLowerCase()));
  const jobTitleWords = (resume.personal.jobTitle || "")
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  const hasRoleInSummary = jobTitleWords.length > 0 && jobTitleWords.some((w) => summaryLower.includes(w));

  let summaryRatio = 0;
  if (summaryWords >= 20 && summaryWords <= 85) summaryRatio += 0.65;
  else if (summaryWords >= 10) summaryRatio += 0.4;
  else if (summaryWords > 0) summaryRatio += 0.2;

  if (summaryWords > 0) {
    if (matchedSummarySkills.length >= 2 || (hasRoleInSummary && matchedSummarySkills.length >= 1)) {
      summaryRatio += 0.35;
    } else if (hasRoleInSummary || matchedSummarySkills.length === 1) {
      summaryRatio += 0.2;
    }
  }
  const summaryScore = scaleSectionPoints(summaryRatio, weights.summary);
  if (summaryRatio >= 0.85) {
    strengths.push("Focused Summary aligned with your title and core skills");
  } else if (!trimmedSummary) {
    improvements.push(`Write a concise 2–4 line Summary highlighting your role and key skills (${weights.summary} pts weight).`);
  } else if (summaryWords < 20) {
    improvements.push("Expand your Summary slightly (20–75 words) with core role keywords.");
  } else if (matchedSummarySkills.length < 2) {
    improvements.push("Include 2–3 of your primary technical skills directly in your Summary.");
  }

  // 3. Education
  const eduEntries = resume.education || [];
  const completeEdu = eduEntries.filter((e) => e.institution?.trim() && e.degree?.trim());
  const partialEdu = eduEntries.filter((e) => e.institution?.trim() || e.degree?.trim());
  let eduRatio = 0;
  if (completeEdu.length >= 1) {
    eduRatio = 0.75;
    const hasFieldOrDetails = completeEdu.some((e) => Boolean(e.fieldOfStudy?.trim() || e.details?.trim()));
    const hasEduDates = completeEdu.some((e) => Boolean(e.startDate?.trim() || e.endDate?.trim() || e.isCurrent));
    if (hasFieldOrDetails) eduRatio += 0.15;
    if (hasEduDates) eduRatio += 0.1;
  } else if (partialEdu.length >= 1) {
    eduRatio = 0.45;
  }
  const eduScore = scaleSectionPoints(eduRatio, weights.education);
  if (eduRatio >= 0.85) strengths.push("Complete Education section with degree, field, and dates");
  else if (completeEdu.length === 0) improvements.push(`Add your Education with degree, institution, and dates (${weights.education} pts weight).`);

  // 4. Skills
  const populatedCategories = (resume.skills || []).filter((g) => (g.skills || []).some((s) => s.trim())).length;
  let skillsRatio = 0;
  if (flatSkills.length >= 10) skillsRatio += 0.6;
  else if (flatSkills.length >= 6) skillsRatio += 0.45;
  else if (flatSkills.length >= 3) skillsRatio += 0.25;
  else if (flatSkills.length >= 1) skillsRatio += 0.1;

  if (populatedCategories >= 3) skillsRatio += 0.4;
  else if (populatedCategories === 2) skillsRatio += 0.25;
  else if (populatedCategories === 1) skillsRatio += 0.1;

  const skillsScore = scaleSectionPoints(skillsRatio, weights.skills);
  if (skillsRatio >= 0.85) {
    strengths.push(`${flatSkills.length} structured skills across ${populatedCategories} categories for ATS keyword indexing`);
  } else if (flatSkills.length < 6) {
    improvements.push(`List 6+ specific, verified skills grouped into clear categories (${weights.skills} pts weight).`);
  } else if (populatedCategories < 2) {
    improvements.push("Organize skills into 2–3 categories so ATS parsers index them cleanly.");
  }

  // 5. Projects
  const projEntries = resume.projects || [];
  const namedProjs = projEntries.filter((p) => p.title?.trim());
  const detailedProjs = namedProjs.filter(
    (p) => (Array.isArray(p.bullets) && p.bullets.some((b) => b.trim())) || Boolean(p.description?.trim())
  );
  const techProjs = namedProjs.filter((p) => Array.isArray(p.technologies) && p.technologies.some((t) => t.trim()));
  const projLines = namedProjs.flatMap((p) =>
    Array.isArray(p.bullets) && p.bullets.length > 0 ? p.bullets : p.description ? [p.description] : []
  );
  const hasProjImpact = projLines.some((l) => STRONG_ACTION_VERB_REGEX.test(l.trim()) || QUANTIFIED_METRIC_REGEX.test(l));

  let projRatio = 0;
  if (namedProjs.length >= 2) projRatio += 0.35;
  else if (namedProjs.length === 1) projRatio += 0.25;

  if (detailedProjs.length >= 2) projRatio += 0.35;
  else if (detailedProjs.length === 1) projRatio += 0.25;

  if (techProjs.length >= 1) projRatio += 0.15;
  if (hasProjImpact || namedProjs.some((p) => Boolean(p.link?.trim()))) projRatio += 0.15;

  const projectsScore = scaleSectionPoints(projRatio, weights.projects);
  if (projRatio >= 0.8) {
    strengths.push("Projects include descriptions, action-oriented outcomes, and tech stacks");
  } else if (namedProjs.length === 0) {
    improvements.push(`Add relevant Projects with bullets and technologies (${weights.projects} pts weight).`);
  } else if (detailedProjs.length === 0 || techProjs.length === 0) {
    improvements.push("Add concrete bullets and tech stacks to your Projects.");
  }

  // 6. Internship
  const internEntries = (resume.experience || []).filter((e) => isInternshipEntry(e));
  const completeIntern = internEntries.filter((e) => e.jobTitle?.trim() && e.company?.trim());
  const datedIntern = completeIntern.filter((e) => e.startDate?.trim() && (e.endDate?.trim() || e.isCurrent));
  const internLines = extractEntryLines(internEntries);
  const internVerbOrMetric = internLines.filter(
    (l) => STRONG_ACTION_VERB_REGEX.test(l) || QUANTIFIED_METRIC_REGEX.test(l)
  ).length;

  let internRatio = 0;
  if (completeIntern.length >= 1) internRatio += 0.45;
  if (datedIntern.length >= 1) internRatio += 0.15;
  if (internLines.length >= 2) internRatio += 0.2;
  else if (internLines.length >= 1) internRatio += 0.1;
  if (internVerbOrMetric >= 1) internRatio += 0.2;

  const internshipScore = scaleSectionPoints(internRatio, weights.internship);
  if (weights.internship > 0) {
    if (internRatio >= 0.8) {
      strengths.push("Internship experience includes company, dates, and concrete bullets");
    } else if (completeIntern.length === 0) {
      improvements.push(`Add an Internship entry (or relevant practical training) if applicable (${weights.internship} pts weight at ${experienceLevel} level).`);
    } else if (internLines.length < 2 || internVerbOrMetric === 0) {
      improvements.push("Strengthen internship bullets with action verbs and measurable results.");
    }
  }

  // 7. Work
  const workEntries = (resume.experience || []).filter((e) => !isInternshipEntry(e));
  const completeWork = workEntries.filter((e) => e.jobTitle?.trim() && e.company?.trim());
  const datedWork = completeWork.filter((e) => e.startDate?.trim() && (e.endDate?.trim() || e.isCurrent));
  const workLines = extractEntryLines(workEntries);
  const actionVerbCount = workLines.filter((line) => STRONG_ACTION_VERB_REGEX.test(line)).length;
  const quantifiedCount = workLines.filter((line) => QUANTIFIED_METRIC_REGEX.test(line)).length;

  let workRatio = 0;
  if (completeWork.length >= 1) workRatio += 0.28;
  if (completeWork.length > 0 && datedWork.length === completeWork.length) workRatio += 0.16;
  else if (datedWork.length > 0) workRatio += 0.08;

  if (workLines.length >= 3) workRatio += 0.2;
  else if (workLines.length >= 1) workRatio += 0.08;

  if (actionVerbCount >= 2) workRatio += 0.16;
  else if (actionVerbCount >= 1) workRatio += 0.08;

  if (quantifiedCount >= 2) workRatio += 0.2;
  else if (quantifiedCount >= 1) workRatio += 0.12;

  const workScore = scaleSectionPoints(workRatio, weights.work);
  if (weights.work > 0) {
    if (workRatio >= 0.8) {
      strengths.push("Work experience demonstrates action verbs, timeline dates, and quantified impact");
    } else if (completeWork.length === 0) {
      improvements.push(`Add Work Experience with role title, company, dates, and impact bullets (${weights.work} pts weight).`);
    } else {
      if (datedWork.length < completeWork.length) {
        improvements.push("Add start and end dates (or Present) to all work roles.");
      }
      if (workLines.length < 3 || actionVerbCount < 2) {
        improvements.push("Start work bullets with strong action verbs (e.g., Engineered, Automated, Built, Reduced).");
      }
      if (quantifiedCount < 2) {
        improvements.push("Quantify more work achievements with real metrics (%, latency, scale, or users) where applicable.");
      }
    }
  }

  // 8. Certificates
  const certEntries = resume.certifications || [];
  const completeCerts = certEntries.filter((c) => c.name?.trim() && (c.issuer?.trim() || c.date?.trim() || c.link?.trim()));
  const partialCerts = certEntries.filter((c) => c.name?.trim());
  let certRatio = 0;
  if (completeCerts.length >= 2) certRatio = 1.0;
  else if (completeCerts.length === 1) certRatio = 0.75;
  else if (partialCerts.length >= 1) certRatio = 0.5;
  const certificatesScore = scaleSectionPoints(certRatio, weights.certificates);
  if (certRatio >= 0.75) {
    strengths.push("Verified Certificates with issuer/dates support your technical credibility");
  } else if (partialCerts.length === 0) {
    improvements.push(`Add relevant Certificates with issuer and issue date (${weights.certificates} pts weight).`);
  }

  const breakdown: AtsCategoryBreakdown[] = [
    {
      category: "Contact",
      score: contactScore,
      maxScore: weights.contact,
      status: toBreakdownStatus(contactScore, weights.contact),
      detail: `${contactScore}/${weights.contact} (name, title, email, phone, links)`,
    },
    {
      category: "Summary",
      score: summaryScore,
      maxScore: weights.summary,
      status: toBreakdownStatus(summaryScore, weights.summary),
      detail: `${summaryScore}/${weights.summary} (${summaryWords} words, ${matchedSummarySkills.length} skill matches)`,
    },
    {
      category: "Education",
      score: eduScore,
      maxScore: weights.education,
      status: toBreakdownStatus(eduScore, weights.education),
      detail: `${eduScore}/${weights.education} (${completeEdu.length} complete entries)`,
    },
    {
      category: "Skills",
      score: skillsScore,
      maxScore: weights.skills,
      status: toBreakdownStatus(skillsScore, weights.skills),
      detail: `${skillsScore}/${weights.skills} (${flatSkills.length} skills across ${populatedCategories} categories)`,
    },
    {
      category: "Projects",
      score: projectsScore,
      maxScore: weights.projects,
      status: toBreakdownStatus(projectsScore, weights.projects),
      detail: `${projectsScore}/${weights.projects} (${namedProjs.length} projects, ${detailedProjs.length} with bullets/desc)`,
    },
    {
      category: "Internship",
      score: internshipScore,
      maxScore: weights.internship,
      status: toBreakdownStatus(internshipScore, weights.internship),
      detail:
        weights.internship === 0
          ? `0/0 (not weighted at ${experienceLevel} level)`
          : `${internshipScore}/${weights.internship} (${completeIntern.length} internships, ${internLines.length} bullets)`,
    },
    {
      category: "Work",
      score: workScore,
      maxScore: weights.work,
      status: toBreakdownStatus(workScore, weights.work),
      detail:
        weights.work === 0
          ? `0/0 (not weighted at ${experienceLevel} level)`
          : `${workScore}/${weights.work} (${completeWork.length} roles, ${workLines.length} bullets, ${quantifiedCount} quantified)`,
    },
    {
      category: "Certificates",
      score: certificatesScore,
      maxScore: weights.certificates,
      status: toBreakdownStatus(certificatesScore, weights.certificates),
      detail: `${certificatesScore}/${weights.certificates} (${partialCerts.length} certificates)`,
    },
  ];

  const totalScore = Math.max(0, Math.min(100, breakdown.reduce((acc, item) => acc + item.score, 0)));
  const grade =
    totalScore >= 85
      ? "Strong ATS Readiness"
      : totalScore >= 70
      ? "Good ATS Readiness"
      : totalScore >= 50
      ? "Fair — Room to Improve"
      : "Needs Work — Missing Key ATS Signals";

  return {
    score: totalScore,
    maxScore: 100,
    grade,
    experienceLevel,
    weightsApplied: weights,
    isJobSpecific: false,
    templateId: resume.templateId,
    breakdown,
    strengths: strengths.slice(0, 5),
    improvements: improvements.slice(0, 6),
    note: `Baseline ATS readiness score calculated out of 100 using ${experienceLevel}-level section weights (no job description required). Paste a job description anytime for role-specific keyword matching.`,
  };
}

export async function getAtsScoreTool(
  resumeId: string,
  userId: string,
  requestedLevel?: ExperienceLevel
): Promise<BaselineAtsScoreResult> {
  const { resume } = await getResumeTool(resumeId, userId);
  return computeBaselineAtsScore(resume, requestedLevel);
}

export type ProfilePlatform = "linkedin" | "github";

export interface ProfileNavigationAction {
  type: "open_url";
  platform: ProfilePlatform;
  url: string;
  label: string;
  source: "resume" | "query" | "search";
}

export interface ResolveProfileLinkResult {
  found: boolean;
  platform: ProfilePlatform;
  url: string | null;
  source: "resume" | "query" | "search" | "missing";
  label: string;
  candidateName?: string;
  reason?: string;
}

const GENERIC_OWNER_WORDS = new Set([
  "me",
  "my",
  "mine",
  "resume",
  "owner",
  "candidate",
  "self",
  "current",
  "the",
  "this",
  "that",
  "particular",
  "profile",
  "user",
  "users",
  "account",
  "page",
  "link",
  "url",
  "his",
  "her",
  "their",
  "your",
  "same",
  "it",
]);

function trimPunctuationAndQuotes(raw: string): string {
  return raw
    .trim()
    .replace(/^[<("'`[\s]+/, "")
    .replace(/[>),.;!?'"`\]\s]+$/, "")
    .trim();
}

export function normalizeSocialProfileUrl(
  platform: ProfilePlatform,
  rawInput: string
): { url: string; source: "direct" | "search" } | null {
  const raw = trimPunctuationAndQuotes(rawInput);
  if (!raw) return null;

  if (/^(?:javascript|data|vbscript|file|blob):/i.test(raw)) {
    return null;
  }

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) {
    return null;
  }

  const looksLikeUrl =
    /^https?:\/\//i.test(raw) ||
    /^(?:www\.|gist\.)?(?:linkedin\.com|github\.com)(?:\/|\?|$)/i.test(raw);

  if (looksLikeUrl) {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      parsed.protocol = "https:";
      const host = parsed.hostname.toLowerCase();
      if (platform === "linkedin") {
        if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
      } else {
        if (host !== "github.com" && !host.endsWith(".github.com")) return null;
      }
      if ((parsed.pathname === "/" || parsed.pathname === "") && !parsed.search) {
        return null;
      }
      return { url: parsed.toString(), source: "direct" };
    } catch {
      return null;
    }
  }

  const cleaned = raw
    .replace(/\s*(?:'s|s')$/i, "")
    .replace(/^@+/, "")
    .replace(/^\/+|\/+$/g, "")
    .trim();
  if (!cleaned) return null;

  if (platform === "linkedin") {
    if (!/\s/.test(cleaned)) {
      if (/^(?:in|company|pub|school)\/[a-z0-9._%-]{1,120}$/i.test(cleaned)) {
        return { url: `https://www.linkedin.com/${cleaned}`, source: "direct" };
      }
      if (/^[a-z0-9][a-z0-9._%-]{0,100}$/i.test(cleaned)) {
        return { url: `https://www.linkedin.com/in/${encodeURIComponent(cleaned)}`, source: "direct" };
      }
    }
    const query = cleaned.replace(/\s+/g, " ");
    if (query.length >= 2 && query.length <= 100) {
      return {
        url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(query)}`,
        source: "search",
      };
    }
    return null;
  }

  // GitHub
  if (!/\s/.test(cleaned)) {
    if (/^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}(?:\/[a-z0-9._-]+)?$/i.test(cleaned)) {
      return { url: `https://github.com/${cleaned}`, source: "direct" };
    }
  }
  const ghQuery = cleaned.replace(/\s+/g, " ");
  if (ghQuery.length >= 2 && ghQuery.length <= 100) {
    return {
      url: `https://github.com/search?q=${encodeURIComponent(ghQuery)}&type=users`,
      source: "search",
    };
  }
  return null;
}

function isTargetReferringToResumeOwner(target: string | undefined, candidateName: string): boolean {
  if (!target) return true;
  const cleaned = trimPunctuationAndQuotes(target)
    .replace(/\s*(?:'s|s')$/i, "")
    .replace(/^@+/, "")
    .toLowerCase();
  if (!cleaned) return true;
  if (GENERIC_OWNER_WORDS.has(cleaned)) return true;

  const normalizedOwner = candidateName.trim().toLowerCase();
  if (!normalizedOwner) return false;
  if (cleaned === normalizedOwner) return true;

  const ownerTokens = normalizedOwner.split(/\s+/).filter((t) => t.length >= 2);
  if (ownerTokens.length > 0 && ownerTokens.includes(cleaned)) return true;
  return false;
}

export async function resolveProfileLinkTool(input: {
  resumeId: string;
  userId: string;
  platform: ProfilePlatform;
  target?: string;
}): Promise<ResolveProfileLinkResult> {
  const { resume } = await getResumeTool(input.resumeId, input.userId);
  const platformName = input.platform === "linkedin" ? "LinkedIn" : "GitHub";
  const candidateName = (resume.personal.fullName || "").trim();

  if (isTargetReferringToResumeOwner(input.target, candidateName)) {
    const primarySaved = input.platform === "linkedin" ? resume.personal.linkedin : resume.personal.github;
    const candidatesToTry = [primarySaved, resume.personal.website].filter(Boolean);

    for (const candidate of candidatesToTry) {
      const normalized = normalizeSocialProfileUrl(input.platform, candidate);
      if (normalized && normalized.source === "direct") {
        return {
          found: true,
          platform: input.platform,
          url: normalized.url,
          source: "resume",
          label: `Open ${candidateName ? `${candidateName}'s ` : ""}${platformName} Profile`,
          candidateName: candidateName || undefined,
        };
      }
    }

    return {
      found: false,
      platform: input.platform,
      url: null,
      source: "missing",
      label: `${platformName} Profile`,
      candidateName: candidateName || undefined,
      reason: `No valid ${platformName} profile link is currently saved on your resume.`,
    };
  }

  const normalizedQuery = normalizeSocialProfileUrl(input.platform, input.target!);
  if (!normalizedQuery) {
    return {
      found: false,
      platform: input.platform,
      url: null,
      source: "missing",
      label: `${platformName} Profile`,
      reason: `Could not resolve a valid ${platformName} profile URL from "${input.target}".`,
    };
  }

  const cleanLabelTarget = trimPunctuationAndQuotes(input.target!).replace(/^@+/, "");
  return {
    found: true,
    platform: input.platform,
    url: normalizedQuery.url,
    source: normalizedQuery.source === "search" ? "search" : "query",
    label:
      normalizedQuery.source === "search"
        ? `Search "${cleanLabelTarget}" on ${platformName}`
        : `Open ${cleanLabelTarget}'s ${platformName} Profile`,
  };
}

export interface MoveResumeContentInput {
  resumeId: string;
  userId: string;
  conversationId?: string | null;
  sourceSection: string;
  sourceTargetId?: string | null;
  destinationSection?: string | null;
  destinationTargetId?: string | null;
  bulletText?: string | null;
  relativePosition?: "before" | "after" | "top" | "bottom" | "swap" | "up" | "down";
  newSectionOrder?: string[];
  explanation?: string;
}

export interface MoveResumeContentResult {
  moved: boolean;
  mode: "reorder_section" | "swap_sections" | "move_bullet" | "move_item";
  proposals: StoredProposal[];
  summary: string;
  error?: string;
}

function resolveSectionOrderKey(raw: string, resume: BuilderResumePayload): string | null {
  const trimmed = raw
    .replace(/^(?:the|my)\s+/i, "")
    .replace(/\s+sections?$/i, "")
    .trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const customMatch = resume.customSections.find(
    (c) =>
      c.id.toLowerCase() === lower ||
      c.title.toLowerCase() === lower ||
      c.title.toLowerCase().includes(lower) ||
      lower.includes(c.title.toLowerCase())
  );
  if (customMatch) return customMatch.id;
  if (resume.sectionOrder.some((s) => s.toLowerCase() === lower)) {
    return resume.sectionOrder.find((s) => s.toLowerCase() === lower)!;
  }
  const normalized = normalizeSectionName(trimmed);
  if (normalized && !["template", "theme", "sectionOrder", "customSections"].includes(normalized)) {
    return normalized;
  }
  return null;
}

function formatSectionKeyLabel(key: string, resume: BuilderResumePayload): string {
  const custom = resume.customSections.find((c) => c.id === key);
  if (custom?.title) return custom.title;
  const labels: Record<string, string> = {
    personal: "Personal Info",
    summary: "Summary",
    experience: "Work Experience",
    internships: "Internships",
    education: "Education",
    skills: "Skills",
    projects: "Projects",
    certifications: "Certifications",
    achievements: "Achievements",
    languages: "Languages",
    interests: "Interests",
    references: "References",
    publications: "Publications",
    volunteer: "Volunteer",
    leadership: "Leadership",
  };
  return labels[key] || key;
}

function findEntryByIdOrText<T extends { id: string }>(
  list: T[],
  targetId: string | null | undefined,
  fieldsOf: (item: T) => Array<string | undefined>
): T | undefined {
  if (list.length === 0) return undefined;
  const clean = (targetId || "").trim();
  if (!clean) return list[0];
  const exactId = list.find((item) => item.id === clean);
  if (exactId) return exactId;
  const idxMatch = clean.match(/^(?:[a-z]+[_-])?#?(\d+)$/i);
  if (idxMatch) {
    const idx = Number(idxMatch[1]) - 1;
    if (idx >= 0 && idx < list.length) return list[idx];
  }
  const lower = clean.toLowerCase();
  return (
    list.find((item) => fieldsOf(item).some((f) => f && f.trim().toLowerCase() === lower)) ||
    list.find((item) =>
      fieldsOf(item).some((f) => f && (f.toLowerCase().includes(lower) || lower.includes(f.toLowerCase())))
    )
  );
}

export async function moveResumeContentTool(input: MoveResumeContentInput): Promise<MoveResumeContentResult> {
  const { resume } = await getResumeTool(input.resumeId, input.userId);
  const srcNormalized = normalizeSectionName(input.sourceSection);
  const dstNormalized = input.destinationSection ? normalizeSectionName(input.destinationSection) : null;

  const isReorderRequest =
    Boolean(input.newSectionOrder?.length) ||
    srcNormalized === "sectionOrder" ||
    dstNormalized === "sectionOrder" ||
    input.relativePosition === "top" ||
    input.relativePosition === "bottom" ||
    input.relativePosition === "swap" ||
    input.relativePosition === "up" ||
    input.relativePosition === "down" ||
    ((input.relativePosition === "before" || input.relativePosition === "after") &&
      !input.sourceTargetId &&
      !input.bulletText);

  if (isReorderRequest) {
    let nextOrder: string[];
    let resultMode: "reorder_section" | "swap_sections" = "reorder_section";
    let defaultExplanation = "";

    if (input.relativePosition === "swap") {
      const sourceKey = resolveSectionOrderKey(input.sourceSection, resume);
      if (!sourceKey) {
        return {
          moved: false,
          mode: "swap_sections",
          proposals: [],
          summary: `Could not identify resume section "${input.sourceSection}" to swap.`,
          error: "UNKNOWN_SOURCE_SECTION",
        };
      }
      const targetKey = input.destinationSection ? resolveSectionOrderKey(input.destinationSection, resume) : null;
      if (!targetKey) {
        return {
          moved: false,
          mode: "swap_sections",
          proposals: [],
          summary: `Please specify which section to swap "${formatSectionKeyLabel(sourceKey, resume)}" with.`,
          error: "UNKNOWN_DESTINATION_SECTION",
        };
      }
      if (sourceKey === targetKey) {
        return {
          moved: false,
          mode: "swap_sections",
          proposals: [],
          summary: `"${formatSectionKeyLabel(sourceKey, resume)}" cannot be swapped with itself.`,
          error: "SAME_SECTION",
        };
      }
      const order = [...resume.sectionOrder];
      if (!order.includes(sourceKey)) order.push(sourceKey);
      if (!order.includes(targetKey)) order.push(targetKey);
      const idxA = order.indexOf(sourceKey);
      const idxB = order.indexOf(targetKey);
      order[idxA] = targetKey;
      order[idxB] = sourceKey;
      nextOrder = order;
      resultMode = "swap_sections";
      defaultExplanation = `Swapped ${formatSectionKeyLabel(sourceKey, resume)} and ${formatSectionKeyLabel(
        targetKey,
        resume
      )} sections: ${nextOrder
        .filter((s) => s !== "personal")
        .map((s) => formatSectionKeyLabel(s, resume))
        .join(" → ")}.`;
    } else if (input.relativePosition === "up" || input.relativePosition === "down") {
      const sourceKey = resolveSectionOrderKey(input.sourceSection, resume);
      if (!sourceKey) {
        return {
          moved: false,
          mode: "reorder_section",
          proposals: [],
          summary: `Could not identify resume section "${input.sourceSection}" to move.`,
          error: "UNKNOWN_SOURCE_SECTION",
        };
      }
      const order = [...resume.sectionOrder];
      if (!order.includes(sourceKey)) order.push(sourceKey);
      const minIdx = order[0] === "personal" && sourceKey !== "personal" ? 1 : 0;
      const curIdx = order.indexOf(sourceKey);
      const targetIdx =
        input.relativePosition === "up"
          ? Math.max(minIdx, curIdx - 1)
          : Math.min(order.length - 1, curIdx + 1);
      if (targetIdx === curIdx) {
        return {
          moved: false,
          mode: "reorder_section",
          proposals: [],
          summary: `${formatSectionKeyLabel(sourceKey, resume)} is already at the ${
            input.relativePosition === "up" ? "top" : "bottom"
          } of your resume.`,
        };
      }
      const displaced = order[targetIdx];
      order[targetIdx] = sourceKey;
      order[curIdx] = displaced;
      nextOrder = order;
      defaultExplanation = `Moved ${formatSectionKeyLabel(sourceKey, resume)} ${input.relativePosition} (swapped with ${formatSectionKeyLabel(
        displaced,
        resume
      )}): ${nextOrder
        .filter((s) => s !== "personal")
        .map((s) => formatSectionKeyLabel(s, resume))
        .join(" → ")}.`;
    } else if (input.newSectionOrder && input.newSectionOrder.length > 0) {
      const mapped = input.newSectionOrder
        .map((s) => resolveSectionOrderKey(s, resume) || s.trim())
        .filter(Boolean);
      const seen = new Set(mapped);
      nextOrder = [...mapped, ...resume.sectionOrder.filter((s) => !seen.has(s))];
      defaultExplanation = `Rearranged resume sections: ${nextOrder
        .filter((s) => s !== "personal")
        .map((s) => formatSectionKeyLabel(s, resume))
        .join(" → ")}.`;
    } else {
      const sourceKey = resolveSectionOrderKey(input.sourceSection, resume);
      if (!sourceKey) {
        return {
          moved: false,
          mode: "reorder_section",
          proposals: [],
          summary: `Could not identify resume section "${input.sourceSection}" to reorder.`,
          error: "UNKNOWN_SOURCE_SECTION",
        };
      }
      const order = [...resume.sectionOrder].filter((s) => s !== sourceKey);
      if (!order.includes("personal") && resume.sectionOrder.includes("personal")) {
        order.unshift("personal");
      }
      if (input.relativePosition === "top") {
        const insertAt = order[0] === "personal" ? 1 : 0;
        order.splice(insertAt, 0, sourceKey);
      } else if (input.relativePosition === "bottom" || !input.destinationSection) {
        order.push(sourceKey);
      } else {
        const targetKey = resolveSectionOrderKey(input.destinationSection, resume);
        if (!targetKey) {
          return {
            moved: false,
            mode: "reorder_section",
            proposals: [],
            summary: `Could not identify destination section "${input.destinationSection}".`,
            error: "UNKNOWN_DESTINATION_SECTION",
          };
        }
        const targetIdx = order.indexOf(targetKey);
        if (targetIdx < 0) {
          order.push(sourceKey);
        } else {
          const insertIdx = input.relativePosition === "after" ? targetIdx + 1 : targetIdx;
          order.splice(insertIdx, 0, sourceKey);
        }
      }
      nextOrder = order;
      defaultExplanation = `Reordered resume sections: ${nextOrder
        .filter((s) => s !== "personal")
        .map((s) => formatSectionKeyLabel(s, resume))
        .join(" → ")}.`;
    }

    const explanation = input.explanation?.trim() || defaultExplanation;
    const proposal = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: "sectionOrder",
      operation: "update",
      proposedData: { sectionOrder: nextOrder },
      explanation,
    });
    return {
      moved: true,
      mode: resultMode,
      proposals: [proposal],
      summary: explanation,
    };
  }

  const customDestByName =
    input.destinationSection &&
    (!dstNormalized ||
      dstNormalized === "customSections" ||
      dstNormalized === "publications" ||
      dstNormalized === "volunteer" ||
      dstNormalized === "leadership")
      ? resume.customSections.find(
          (c) =>
            c.id === input.destinationSection ||
            c.id === dstNormalized ||
            c.title.toLowerCase().includes(input.destinationSection!.trim().toLowerCase())
        )
      : undefined;

  const destSection: SupportedSection | null = dstNormalized || (customDestByName ? "customSections" : null);
  if (!destSection) {
    return {
      moved: false,
      mode: input.bulletText ? "move_bullet" : "move_item",
      proposals: [],
      summary: `Could not identify destination section "${input.destinationSection || ""}".`,
      error: "UNKNOWN_DESTINATION_SECTION",
    };
  }

  // Resolve source custom section fallback if the user passed custom section name directly
  const customSourceByName =
    !srcNormalized ||
    srcNormalized === "customSections" ||
    srcNormalized === "publications" ||
    srcNormalized === "volunteer" ||
    srcNormalized === "leadership"
      ? resume.customSections.find(
          (c) =>
            c.id === input.sourceSection ||
            c.id === srcNormalized ||
            c.title.toLowerCase().includes(input.sourceSection.trim().toLowerCase())
        )
      : undefined;

  const effectiveSourceSection: SupportedSection | null = srcNormalized || (customSourceByName ? "customSections" : null);
  if (!effectiveSourceSection) {
    return {
      moved: false,
      mode: input.bulletText ? "move_bullet" : "move_item",
      proposals: [],
      summary: `Could not identify source section "${input.sourceSection}".`,
      error: "UNKNOWN_SOURCE_SECTION",
    };
  }

  // Case 2: Move a bullet / sub-item between items (same section or cross-section)
  if (input.bulletText && input.bulletText.trim()) {
    const rawBullet = input.bulletText.trim();
    const bulletNeedle = rawBullet.toLowerCase();

    const extractSourceBulletsAndTarget = (): { targetId: string; bullets: string[]; matchedBullet: string; label: string } | null => {
      if (effectiveSourceSection === "experience" || effectiveSourceSection === "internships") {
        const list = resume.experience.filter((e) =>
          effectiveSourceSection === "internships" ? isInternshipEntry(e) : !isInternshipEntry(e)
        );
        const item = findEntryByIdOrText(list, input.sourceTargetId, (e) => [
          e.jobTitle,
          e.company,
          `${e.jobTitle} at ${e.company}`,
        ]);
        if (!item) return null;
        const bullets = item.bullets.length ? item.bullets : item.description.split(/\r?\n/).filter(Boolean);
        const matched =
          bullets.find((b) => b.trim().toLowerCase() === bulletNeedle) ||
          bullets.find((b) => b.toLowerCase().includes(bulletNeedle)) ||
          rawBullet;
        return { targetId: item.id, bullets, matchedBullet: matched, label: `${item.jobTitle} at ${item.company}` };
      }
      if (effectiveSourceSection === "projects") {
        const item = findEntryByIdOrText(resume.projects, input.sourceTargetId, (p) => [p.title, p.role]);
        if (!item) return null;
        const bullets = item.bullets.length ? item.bullets : item.description.split(/\r?\n/).filter(Boolean);
        const matched =
          bullets.find((b) => b.trim().toLowerCase() === bulletNeedle) ||
          bullets.find((b) => b.toLowerCase().includes(bulletNeedle)) ||
          rawBullet;
        return { targetId: item.id, bullets, matchedBullet: matched, label: item.title };
      }
      if (effectiveSourceSection === "publications" || effectiveSourceSection === "volunteer" || effectiveSourceSection === "leadership" || effectiveSourceSection === "customSections") {
        const item = customSourceByName || findEntryByIdOrText(resume.customSections, input.sourceTargetId, (c) => [c.title, c.id]);
        if (!item) return null;
        const items = item.items || [];
        const matched =
          items.find((b) => b.trim().toLowerCase() === bulletNeedle) ||
          items.find((b) => b.toLowerCase().includes(bulletNeedle)) ||
          rawBullet;
        return { targetId: item.id, bullets: items, matchedBullet: matched, label: item.title };
      }
      return null;
    };

    const srcInfo = extractSourceBulletsAndTarget();
    if (!srcInfo) {
      return {
        moved: false,
        mode: "move_bullet",
        proposals: [],
        summary: `Could not find matching source item in "${effectiveSourceSection}".`,
        error: "SOURCE_ITEM_NOT_FOUND",
      };
    }

    // Resolve destination target item if applicable
    let dstTargetId = input.destinationTargetId ?? null;
    if (destSection === "experience" || destSection === "internships") {
      const dstList = resume.experience.filter((e) =>
        destSection === "internships" ? isInternshipEntry(e) : !isInternshipEntry(e)
      );
      const dstItem = findEntryByIdOrText(dstList, dstTargetId, (e) => [e.jobTitle, e.company, `${e.jobTitle} at ${e.company}`]);
      if (dstItem) dstTargetId = dstItem.id;
    } else if (destSection === "projects") {
      const dstItem = findEntryByIdOrText(resume.projects, dstTargetId, (p) => [p.title, p.role]);
      if (dstItem) dstTargetId = dstItem.id;
    } else if (destSection === "education") {
      const dstItem = findEntryByIdOrText(resume.education, dstTargetId, (ed) => [ed.institution, ed.degree]);
      if (dstItem) dstTargetId = dstItem.id;
    } else if (destSection === "customSections" || destSection === "publications" || destSection === "volunteer" || destSection === "leadership") {
      const dstItem = findEntryByIdOrText(resume.customSections, dstTargetId || input.destinationSection, (c) => [c.title, c.id]);
      if (dstItem) dstTargetId = dstItem.id;
    }

    const proposals: StoredProposal[] = [];
    // Stage destination addition FIRST so no data can be lost if user applies only one card
    const destPayload: Record<string, unknown> =
      destSection === "education"
        ? { addDetails: [srcInfo.matchedBullet] }
        : destSection === "skills"
          ? { skills: [srcInfo.matchedBullet] }
          : destSection === "achievements"
            ? { title: srcInfo.matchedBullet, description: srcInfo.matchedBullet }
            : destSection === "summary"
              ? { summary: resume.summary ? `${resume.summary.trim()} ${srcInfo.matchedBullet}` : srcInfo.matchedBullet }
              : { addBullets: [srcInfo.matchedBullet] };

    const destOperation: SupportedOperation =
      destSection === "skills" || destSection === "achievements" ? "add" : "update";

    const destProposal = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: destSection,
      operation: destOperation,
      targetId: destTargetId,
      proposedData: destPayload,
      explanation: `Added moved bullet point into ${destSection}${dstTargetId ? "" : ""}: "${srcInfo.matchedBullet}".`,
    });
    proposals.push(destProposal);

    const srcProposal = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: effectiveSourceSection,
      operation: "update",
      targetId: srcInfo.targetId,
      proposedData: { removeBullets: [srcInfo.matchedBullet] },
      explanation: `Removed moved bullet point from ${srcInfo.label}: "${srcInfo.matchedBullet}".`,
    });
    proposals.push(srcProposal);

    const summary =
      input.explanation?.trim() ||
      `Moved bullet "${srcInfo.matchedBullet}" from ${effectiveSourceSection} (${srcInfo.label}) to ${destSection}.`;
    return {
      moved: true,
      mode: "move_bullet",
      proposals,
      summary,
    };
  }

  // Case 3: Move an entire entry from effectiveSourceSection -> destSection
  const destPayloadList: Array<{ data: Record<string, unknown>; label: string }> = [];
  let sourceRemoveTargetId: string | null = null;

  if (effectiveSourceSection === "experience" || effectiveSourceSection === "internships") {
    const srcList = resume.experience.filter((e) =>
      effectiveSourceSection === "internships" ? isInternshipEntry(e) : !isInternshipEntry(e)
    );
    const srcItem = findEntryByIdOrText(srcList, input.sourceTargetId, (e) => [
      e.jobTitle,
      e.company,
      `${e.jobTitle} at ${e.company}`,
    ]);
    if (!srcItem) {
      return {
        moved: false,
        mode: "move_item",
        proposals: [],
        summary: `No matching entry found in ${effectiveSourceSection} to move.`,
        error: "SOURCE_ITEM_NOT_FOUND",
      };
    }
    sourceRemoveTargetId = srcItem.id;
    const bullets = srcItem.bullets.length ? srcItem.bullets : srcItem.description.split(/\r?\n/).filter(Boolean);

    if (destSection === "experience" || destSection === "internships") {
      destPayloadList.push({
        label: `${srcItem.jobTitle} at ${srcItem.company}`,
        data: {
          jobTitle: srcItem.jobTitle,
          company: srcItem.company,
          location: srcItem.location,
          startDate: srcItem.startDate,
          endDate: srcItem.isCurrent ? "" : srcItem.endDate,
          isCurrent: srcItem.isCurrent,
          employmentType: destSection === "internships" ? "Internship" : "Full-time",
          description: srcItem.description,
          bullets,
        },
      });
    } else if (destSection === "projects") {
      destPayloadList.push({
        label: `${srcItem.jobTitle} (${srcItem.company})`,
        data: {
          title: srcItem.company ? `${srcItem.jobTitle} — ${srcItem.company}` : srcItem.jobTitle,
          role: srcItem.jobTitle,
          startDate: srcItem.startDate,
          endDate: srcItem.endDate,
          description: srcItem.description,
          bullets,
        },
      });
    } else {
      destPayloadList.push({
        label: `${srcItem.jobTitle} at ${srcItem.company}`,
        data: {
          title: `${srcItem.jobTitle}${srcItem.company ? ` at ${srcItem.company}` : ""}`,
          content: srcItem.description,
          items: bullets.length ? bullets : [`${srcItem.jobTitle} at ${srcItem.company}`],
          description: srcItem.description || `${srcItem.jobTitle} at ${srcItem.company}`,
        },
      });
    }
  } else if (effectiveSourceSection === "projects") {
    const srcItem = findEntryByIdOrText(resume.projects, input.sourceTargetId, (p) => [p.title, p.role]);
    if (!srcItem) {
      return {
        moved: false,
        mode: "move_item",
        proposals: [],
        summary: "No matching project entry found to move.",
        error: "SOURCE_ITEM_NOT_FOUND",
      };
    }
    sourceRemoveTargetId = srcItem.id;
    const bullets = srcItem.bullets.length ? srcItem.bullets : srcItem.description.split(/\r?\n/).filter(Boolean);

    if (destSection === "experience" || destSection === "internships") {
      destPayloadList.push({
        label: srcItem.title,
        data: {
          jobTitle: srcItem.role || srcItem.title,
          company: srcItem.role ? srcItem.title : "Project",
          startDate: srcItem.startDate,
          endDate: srcItem.endDate,
          employmentType: destSection === "internships" ? "Internship" : "Full-time",
          description: srcItem.description,
          bullets,
        },
      });
    } else {
      destPayloadList.push({
        label: srcItem.title,
        data: {
          title: srcItem.title,
          content: srcItem.description,
          items: bullets.length ? bullets : [srcItem.title],
          description: srcItem.description || srcItem.title,
        },
      });
    }
  } else if (effectiveSourceSection === "certifications") {
    const srcItem = findEntryByIdOrText(resume.certifications, input.sourceTargetId, (c) => [c.name, c.issuer]);
    if (!srcItem) {
      return {
        moved: false,
        mode: "move_item",
        proposals: [],
        summary: "No matching certification found to move.",
        error: "SOURCE_ITEM_NOT_FOUND",
      };
    }
    sourceRemoveTargetId = srcItem.id;
    destPayloadList.push({
      label: srcItem.name,
      data: {
        title: srcItem.name,
        date: srcItem.date,
        description: srcItem.issuer ? `Issued by ${srcItem.issuer}` : srcItem.name,
        items: [srcItem.issuer ? `${srcItem.name} (${srcItem.issuer})` : srcItem.name],
      },
    });
  } else if (effectiveSourceSection === "achievements") {
    const srcItem = findEntryByIdOrText(resume.achievements, input.sourceTargetId, (a) => [a.title, a.description]);
    if (!srcItem) {
      return {
        moved: false,
        mode: "move_item",
        proposals: [],
        summary: "No matching achievement found to move.",
        error: "SOURCE_ITEM_NOT_FOUND",
      };
    }
    sourceRemoveTargetId = srcItem.id;
    destPayloadList.push({
      label: srcItem.title,
      data: {
        name: srcItem.title,
        title: srcItem.title,
        date: srcItem.date,
        content: srcItem.description,
        description: srcItem.description,
        items: [srcItem.description ? `${srcItem.title}: ${srcItem.description}` : srcItem.title],
      },
    });
  } else if (effectiveSourceSection === "publications" || effectiveSourceSection === "volunteer" || effectiveSourceSection === "leadership" || effectiveSourceSection === "customSections") {
    const srcItem = customSourceByName || findEntryByIdOrText(resume.customSections, input.sourceTargetId, (c) => [c.title, c.id]);
    if (!srcItem) {
      return {
        moved: false,
        mode: "move_item",
        proposals: [],
        summary: `No matching section item found in "${input.sourceSection}" to move.`,
        error: "SOURCE_ITEM_NOT_FOUND",
      };
    }
    sourceRemoveTargetId = srcItem.id;
    const bullets = srcItem.items?.length ? srcItem.items : srcItem.content ? srcItem.content.split(/\r?\n/).filter(Boolean) : [];
    destPayloadList.push({
      label: srcItem.title,
      data:
        destSection === "experience" || destSection === "internships"
          ? {
              jobTitle: srcItem.title,
              company: srcItem.title,
              employmentType: destSection === "internships" ? "Internship" : "Full-time",
              description: srcItem.content,
              bullets,
            }
          : destSection === "projects"
            ? {
                title: srcItem.title,
                description: srcItem.content,
                bullets,
              }
            : {
                title: srcItem.title,
                content: srcItem.content,
                items: bullets,
                description: srcItem.content || bullets.join("; "),
              },
    });
  }

  if (destPayloadList.length === 0 || !sourceRemoveTargetId) {
    return {
      moved: false,
      mode: "move_item",
      proposals: [],
      summary: `Moving an entry from "${effectiveSourceSection}" to "${destSection}" is not supported or the item was not found.`,
      error: "UNSUPPORTED_MOVE",
    };
  }

  const proposals: StoredProposal[] = [];
  for (const item of destPayloadList) {
    const addProp = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: destSection,
      operation: "add",
      targetId: input.destinationTargetId ?? customDestByName?.id ?? null,
      proposedData: item.data,
      explanation: `Moved "${item.label}" into ${destSection}.`,
    });
    proposals.push(addProp);
  }

  const removeProp = await createEditProposalTool({
    resumeId: input.resumeId,
    userId: input.userId,
    conversationId: input.conversationId,
    section: effectiveSourceSection,
    operation: "remove",
    targetId: sourceRemoveTargetId,
    proposedData: {},
    explanation: `Removed "${destPayloadList[0].label}" from ${effectiveSourceSection} after moving it to ${destSection}.`,
  });
  proposals.push(removeProp);

  const summary =
    input.explanation?.trim() ||
    `Moved "${destPayloadList[0].label}" from ${effectiveSourceSection} to ${destSection}.`;
  return {
    moved: true,
    mode: "move_item",
    proposals,
    summary,
  };
}

export interface ManageResumeSectionInput {
  resumeId: string;
  userId: string;
  conversationId?: string | null;
  action: "add" | "remove" | "hide" | "show";
  sectionName: string;
  title?: string;
  content?: string;
  items?: string[];
  position?: "top" | "bottom" | "before" | "after";
  anchorSection?: string;
  explanation?: string;
}

export interface ManageResumeSectionResult {
  success: boolean;
  action: "add" | "remove" | "hide" | "show";
  sectionKey: string;
  proposals: StoredProposal[];
  summary: string;
  error?: string;
}

export async function manageResumeSectionTool(input: ManageResumeSectionInput): Promise<ManageResumeSectionResult> {
  const { resume } = await getResumeTool(input.resumeId, input.userId);
  const rawName = input.sectionName.trim();
  const lowerName = rawName.toLowerCase();

  const customMatch = resume.customSections.find(
    (c) =>
      c.id.toLowerCase() === lowerName ||
      c.title.toLowerCase() === lowerName ||
      (lowerName.length >= 3 && c.title.toLowerCase().includes(lowerName))
  );
  const norm = normalizeSectionName(rawName);

  if (norm === "personal" || norm === "template" || norm === "theme" || norm === "sectionOrder") {
    return {
      success: false,
      action: input.action,
      sectionKey: norm,
      proposals: [],
      summary: `Cannot ${input.action} built-in metadata section "${rawName}" as a resume section.`,
      error: "UNSUPPORTED_SECTION_ACTION",
    };
  }

  const proposals: StoredProposal[] = [];

  if (input.action === "hide" || input.action === "show") {
    const key = customMatch?.id || norm || rawName;
    const label = customMatch?.title || norm || rawName;
    const prop = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: "sectionOrder",
      operation: "update",
      proposedData: input.action === "hide" ? { hideSection: key } : { showSection: key },
      explanation: input.explanation?.trim() || `${input.action === "hide" ? "Hid" : "Shown"} the "${label}" section.`,
    });
    proposals.push(prop);
    return {
      success: true,
      action: input.action,
      sectionKey: key,
      proposals,
      summary: prop.explanation,
    };
  }

  if (input.action === "remove") {
    if (customMatch) {
      const prop = await createEditProposalTool({
        resumeId: input.resumeId,
        userId: input.userId,
        conversationId: input.conversationId,
        section: "customSections",
        operation: "remove",
        targetId: customMatch.id,
        proposedData: { id: customMatch.id, wholeSection: true },
        explanation: input.explanation?.trim() || `Removed the "${customMatch.title}" section from the resume.`,
      });
      proposals.push(prop);
      return {
        success: true,
        action: "remove",
        sectionKey: customMatch.id,
        proposals,
        summary: prop.explanation,
      };
    }

    if (!norm) {
      return {
        success: false,
        action: "remove",
        sectionKey: rawName,
        proposals: [],
        summary: `Section "${rawName}" does not exist on your resume.`,
        error: "SECTION_NOT_FOUND",
      };
    }

    const snap = extractSectionSnapshot(resume, norm);
    const hasItems = Array.isArray(snap) ? snap.length > 0 : Boolean(snap);
    const inOrder = resume.sectionOrder.includes(norm);
    if (!inOrder && !hasItems) {
      return {
        success: false,
        action: "remove",
        sectionKey: norm,
        proposals: [],
        summary: `The "${rawName}" section is not currently present on your resume.`,
        error: "SECTION_NOT_FOUND",
      };
    }

    const prop = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: norm,
      operation: "remove",
      targetId: null,
      proposedData: { wholeSection: true },
      explanation: input.explanation?.trim() || `Removed the "${rawName}" section from your resume.`,
    });
    proposals.push(prop);
    return {
      success: true,
      action: "remove",
      sectionKey: norm,
      proposals,
      summary: prop.explanation,
    };
  }

  // action === "add"
  const cleanItems = (input.items || []).map((x) => x.trim()).filter(Boolean);
  const cleanContent = input.content?.trim() || "";
  const isCustomKind =
    Boolean(customMatch) ||
    !norm ||
    norm === "customSections" ||
    norm === "publications" ||
    norm === "volunteer" ||
    norm === "leadership";

  if (isCustomKind) {
    const targetSection: SupportedSection =
      norm && ["publications", "volunteer", "leadership"].includes(norm) && !customMatch ? norm : "customSections";
    const secId =
      customMatch?.id ||
      (targetSection === "customSections" ? `custom-${Date.now()}` : targetSection);
    const secTitle =
      input.title?.trim() ||
      customMatch?.title ||
      (norm === "publications"
        ? "Publications"
        : norm === "volunteer"
          ? "Volunteer Experience"
          : norm === "leadership"
            ? "Leadership Experience"
            : rawName);

    const addProp = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: targetSection,
      operation: "add",
      targetId: customMatch?.id ?? null,
      proposedData: {
        ...(targetSection === "customSections" ? { id: secId } : {}),
        title: secTitle,
        content: cleanContent,
        items: cleanItems,
      },
      explanation:
        input.explanation?.trim() ||
        `Added the "${secTitle}" section to your resume${cleanItems.length ? ` with ${cleanItems.length} item(s)` : ""}.`,
    });
    proposals.push(addProp);

    if (input.position) {
      const orderProp = await createEditProposalTool({
        resumeId: input.resumeId,
        userId: input.userId,
        conversationId: input.conversationId,
        section: "sectionOrder",
        operation: "update",
        proposedData: {
          addSection: secId,
          position: input.position,
          ...(input.anchorSection ? { anchorSection: input.anchorSection } : {}),
        },
        explanation: `Placed "${secTitle}" at the requested position in sectionOrder.`,
      });
      proposals.push(orderProp);
    }

    return {
      success: true,
      action: "add",
      sectionKey: secId,
      proposals,
      summary: addProp.explanation,
    };
  }

  // Standard built-in sections (summary, interests, skills, projects, certifications, achievements, languages, references, education, experience, internships)
  if ((norm === "summary" || norm === "interests") && cleanContent) {
    const contentProp = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: norm,
      operation: "add",
      proposedData: norm === "summary" ? { summary: cleanContent } : { interests: cleanContent },
      explanation: input.explanation?.trim() || `Added the "${norm}" section with your provided content.`,
    });
    proposals.push(contentProp);
  } else if (norm === "skills" && cleanItems.length > 0) {
    const skillProp = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: "skills",
      operation: "add",
      proposedData: { skills: cleanItems },
      explanation: input.explanation?.trim() || `Added the Skills section with ${cleanItems.join(", ")}.`,
    });
    proposals.push(skillProp);
  } else if (norm === "achievements" && cleanItems.length > 0) {
    for (const itemTitle of cleanItems) {
      const achProp = await createEditProposalTool({
        resumeId: input.resumeId,
        userId: input.userId,
        conversationId: input.conversationId,
        section: "achievements",
        operation: "add",
        proposedData: { title: itemTitle },
        explanation: `Added "${itemTitle}" under Achievements.`,
      });
      proposals.push(achProp);
    }
  } else {
    const alreadyVisible = resume.sectionOrder.includes(norm) && !resume.hiddenSections.includes(norm);
    if (alreadyVisible) {
      return {
        success: true,
        action: "add",
        sectionKey: norm,
        proposals: [],
        summary: `The "${rawName}" section is already on your resume. Share specific details or items and I can add them under it.`,
      };
    }

    const orderProp = await createEditProposalTool({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      section: "sectionOrder",
      operation: "add",
      proposedData: {
        addSection: norm,
        ...(input.position ? { position: input.position } : {}),
        ...(input.anchorSection ? { anchorSection: input.anchorSection } : {}),
      },
      explanation: input.explanation?.trim() || `Added the "${rawName}" section to your resume.`,
    });
    proposals.push(orderProp);
  }

  return {
    success: true,
    action: "add",
    sectionKey: norm,
    proposals,
    summary: proposals[0]?.explanation || `Added the "${rawName}" section to your resume.`,
  };
}
