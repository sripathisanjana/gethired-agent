import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  achievements,
  certifications,
  education,
  experiences,
  personalInformation,
  projects,
  resumeSectionSettings,
  resumeUploads,
  resumeVersions,
  resumes,
  skills,
} from "@/db/schema";
import { inferSkillCategoryFromName, normalizeSkillCategory } from "@/types/canonical-resume";

/**
 * Classifies whether an experience entry belongs in Internships vs Work Experience.
 * Explicit employmentType overrides jobTitle keywords so moving items between
 * Internships and Work Experience stays sticky even when titles contain "Intern".
 */
export function isInternshipEntry(entry: {
  employmentType?: string | null;
  jobTitle?: string | null;
}): boolean {
  const emp = String(entry.employmentType || "").trim();
  if (/^intern/i.test(emp)) return true;
  if (/full[-\s]?time|part[-\s]?time|contract|freelance|permanent|regular/i.test(emp)) {
    return false;
  }
  return /intern/i.test(String(entry.jobTitle || ""));
}

export interface BuilderResumePayload {
  id: string;
  atsScore: number | null;
  experienceLevel: "fresher" | "entry" | "experienced" | "senior" | null;
  scoreStatus: "awaiting_confirmation" | "confirmed" | null;
  title: string;
  templateId: string;
  createdAt: number;
  updatedAt: number;
  sourceType: "built" | "uploaded";
  theme: {
    fontFamily: string;
    headingFont?: string;
    fontSize: number;
    lineHeight: number;
    primaryColor: string;
    headingColor?: string;
    nameColor?: string;
    textColor?: string;
    sectionSpacing: number;
    margin: number;
    sidebarWidth?: number;
  };
  sectionOrder: string[];
  hiddenSections: string[];
  sectionTitles: Record<string, string>;
  customSections: Array<{ id: string; title: string; content?: string; items?: string[] }>;
  personal: {
    fullName: string;
    jobTitle: string;
    email: string;
    phone: string;
    location: string;
    website: string;
    linkedin: string;
    github: string;
    photoUrl?: string;
  };
  summary: string;
  experience: Array<{
    id: string;
    jobTitle: string;
    company: string;
    location: string;
    startDate: string;
    endDate: string;
    isCurrent: boolean;
    employmentType?: string;
    description: string;
    bullets: string[];
  }>;
  education: Array<{
    id: string;
    institution: string;
    degree: string;
    fieldOfStudy: string;
    startDate: string;
    endDate: string;
    isCurrent: boolean;
    details: string;
  }>;
  projects: Array<{
    id: string;
    title: string;
    role: string;
    link: string;
    startDate: string;
    endDate: string;
    isOngoing: boolean;
    description: string;
    bullets: string[];
    technologies: string[];
  }>;
  skills: Array<{
    id: string;
    name: string;
    skills: string[];
  }>;
  certifications: Array<{
    id: string;
    name: string;
    issuer: string;
    date: string;
    link: string;
  }>;
  languages: Array<{
    id: string;
    language: string;
    proficiency: string;
  }>;
  achievements: Array<{
    id: string;
    title: string;
    date: string;
    description: string;
  }>;
  interests: string;
  references: Array<{
    id: string;
    name: string;
    jobTitle: string;
    company: string;
    email: string;
    phone: string;
  }>;
}

const DEFAULT_SECTION_ORDER = [
  "personal",
  "summary",
  "experience",
  "education",
  "skills",
  "projects",
];

function formatDateIso(val: Date | string | null | undefined): string {
  if (!val) return "";
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? "" : val.toISOString().slice(0, 7);
  }
  const str = String(val).trim();
  if (!str) return "";
  if (/^\d{4}-\d{2}/.test(str)) return str.slice(0, 7);
  return str;
}

export async function getOwnedResumeRow(resumeId: string, userId: string) {
  const [row] = await db
    .select()
    .from(resumes)
    .where(and(eq(resumes.id, resumeId), eq(resumes.userId, userId), isNull(resumes.deletedAt)))
    .limit(1);
  return row ?? null;
}

export function nextMonotonicTimestamp(previous?: Date | null): Date {
  const now = Date.now();
  const prevMs = previous ? new Date(previous).getTime() : 0;
  return new Date(Math.max(now, prevMs + 1));
}

export async function touchResumeUpdatedAt(resumeId: string, previous?: Date | null): Promise<Date> {
  const nextAt = nextMonotonicTimestamp(previous);
  await db.update(resumes).set({ updatedAt: nextAt }).where(eq(resumes.id, resumeId));
  return nextAt;
}

export async function getResumeSnapshot(resumeId: string) {
  const [
    [resume],
    [personal],
    experienceRows,
    educationRows,
    skillRows,
    projectRows,
    certificationRows,
    achievementRows,
    [sectionSettings],
    [latestUpload],
  ] = await Promise.all([
    db.select().from(resumes).where(eq(resumes.id, resumeId)).limit(1),
    db.select().from(personalInformation).where(eq(personalInformation.resumeId, resumeId)).limit(1),
    db.select().from(experiences).where(eq(experiences.resumeId, resumeId)).orderBy(asc(experiences.displayOrder)),
    db.select().from(education).where(eq(education.resumeId, resumeId)).orderBy(asc(education.displayOrder)),
    db.select().from(skills).where(eq(skills.resumeId, resumeId)).orderBy(asc(skills.displayOrder)),
    db.select().from(projects).where(eq(projects.resumeId, resumeId)).orderBy(asc(projects.displayOrder)),
    db.select().from(certifications).where(eq(certifications.resumeId, resumeId)).orderBy(asc(certifications.displayOrder)),
    db.select().from(achievements).where(eq(achievements.resumeId, resumeId)).orderBy(asc(achievements.displayOrder)),
    db.select().from(resumeSectionSettings).where(eq(resumeSectionSettings.resumeId, resumeId)).limit(1),
    db.select().from(resumeUploads).where(eq(resumeUploads.resumeId, resumeId)).orderBy(desc(resumeUploads.createdAt)).limit(1),
  ]);

  if (!resume) return null;

  return {
    resume,
    personal: personal ?? null,
    experiences: experienceRows,
    education: educationRows,
    skills: skillRows,
    projects: projectRows,
    certifications: certificationRows,
    achievements: achievementRows,
    sectionSettings: sectionSettings ?? null,
    latestUpload: latestUpload ?? null,
  };
}

export type ResumeSnapshot = NonNullable<Awaited<ReturnType<typeof getResumeSnapshot>>>;

export function snapshotToBuilderResume(snapshot: ResumeSnapshot): BuilderResumePayload {
  const r = snapshot.resume;
  const p = snapshot.personal;
  const canonical = (r.canonicalResume || {}) as Record<string, any>;
  const rawCustomSections = Array.isArray(r.customSections) ? (r.customSections as Array<Record<string, any>>) : [];

  const interestsSec = rawCustomSections.find((c) => c?.id === "section-interests" || /^interests?$/i.test(String(c?.title || "")));
  const referencesSec = rawCustomSections.find((c) => c?.id === "section-references" || /^references?$/i.test(String(c?.title || "")));
  const languagesSec = rawCustomSections.find((c) => c?.id === "custom-sec-languages" || /^languages?$/i.test(String(c?.title || "")));

  const visibleCustomSections = rawCustomSections
    .filter(
      (c) =>
        c?.id !== "section-interests" &&
        c?.id !== "section-references" &&
        c?.id !== "custom-sec-languages" &&
        !/^interests?$/i.test(String(c?.title || "")) &&
        !/^references?$/i.test(String(c?.title || ""))
    )
    .map((c, idx) => ({
      id: String(c.id || `custom-${idx}`),
      title: String(c.title || "Custom Section"),
      content: typeof c.content === "string" ? c.content : "",
      items: Array.isArray(c.items) ? c.items.map(String) : [],
    }));

  let references: BuilderResumePayload["references"] = [];
  if (typeof referencesSec?.content === "string" && referencesSec.content.trim()) {
    try {
      const parsed = JSON.parse(referencesSec.content);
      if (Array.isArray(parsed)) references = parsed;
    } catch {
      references = [];
    }
  }

  let languages: BuilderResumePayload["languages"] = Array.isArray(canonical.languages)
    ? canonical.languages.map((l: any, i: number) => ({
        id: String(l.id || `lang-${i}`),
        language: String(l.language || ""),
        proficiency: String(l.proficiency || "Professional"),
      }))
    : [];
  if (languages.length === 0 && Array.isArray(languagesSec?.items)) {
    languages = languagesSec.items.map((item: unknown, i: number) => {
      const m = String(item).match(/^(.+?)\s*\((.+)\)\s*$/);
      return {
        id: `lang-${i}`,
        language: m ? m[1].trim() : String(item).trim(),
        proficiency: m ? m[2].trim() : "Professional",
      };
    });
  }

  // Group skills by category while preserving order
  const skillBuckets = new Map<string, string[]>();
  for (const sk of snapshot.skills) {
    const cat = normalizeSkillCategory(sk.category || inferSkillCategoryFromName(sk.name));
    if (!skillBuckets.has(cat)) skillBuckets.set(cat, []);
    const arr = skillBuckets.get(cat)!;
    if (!arr.some((x) => x.toLowerCase() === sk.name.toLowerCase())) {
      arr.push(sk.name);
    }
  }
  const skillGroups = Array.from(skillBuckets.entries()).map(([cat, list]) => ({
    id: cat,
    name: cat,
    skills: list,
  }));

  const storedOrder = Array.isArray(r.sectionOrder) && (r.sectionOrder as string[]).length > 0
    ? [...(r.sectionOrder as string[])]
    : [...DEFAULT_SECTION_ORDER];

  // Ensure sections with content are included in sectionOrder if not already present
  const orderSet = new Set(storedOrder);
  const ensureInOrder = (key: string, cond: boolean) => {
    if (cond && !orderSet.has(key)) {
      storedOrder.push(key);
      orderSet.add(key);
    }
  };
  ensureInOrder(
    "internships",
    snapshot.experiences.some((e) => isInternshipEntry(e))
  );
  ensureInOrder("certifications", snapshot.certifications.length > 0);
  ensureInOrder("achievements", snapshot.achievements.length > 0);
  ensureInOrder("languages", languages.length > 0);
  ensureInOrder("interests", Boolean(interestsSec?.content));
  ensureInOrder("references", references.length > 0);
  for (const cs of visibleCustomSections) {
    ensureInOrder(cs.id, true);
  }

  const themeRaw = (r.theme || {}) as Record<string, unknown>;
  const theme = {
    fontFamily: typeof themeRaw.fontFamily === "string" ? themeRaw.fontFamily : r.bodyFont || "Plus Jakarta Sans",
    headingFont:
      typeof themeRaw.headingFont === "string"
        ? themeRaw.headingFont
        : r.headingFont && r.headingFont !== r.bodyFont
          ? r.headingFont
          : undefined,
    fontSize: typeof themeRaw.fontSize === "number" ? themeRaw.fontSize : 14,
    lineHeight: typeof themeRaw.lineHeight === "number" ? themeRaw.lineHeight : 1.45,
    primaryColor: typeof themeRaw.primaryColor === "string" ? themeRaw.primaryColor : r.accentColor || "#0284c7",
    headingColor: typeof themeRaw.headingColor === "string" ? themeRaw.headingColor : undefined,
    nameColor: typeof themeRaw.nameColor === "string" ? themeRaw.nameColor : undefined,
    textColor: typeof themeRaw.textColor === "string" ? themeRaw.textColor : undefined,
    sectionSpacing: typeof themeRaw.sectionSpacing === "number" ? themeRaw.sectionSpacing : 16,
    margin: typeof themeRaw.margin === "number" ? themeRaw.margin : 36,
    sidebarWidth: typeof themeRaw.sidebarWidth === "number" ? themeRaw.sidebarWidth : undefined,
  };

  return {
    id: r.id,
    atsScore: r.atsScore ?? null,
    experienceLevel: (r.experienceLevel as BuilderResumePayload["experienceLevel"]) ?? null,
    scoreStatus: typeof r.atsScore === "number" ? "confirmed" : "awaiting_confirmation",
    title: r.name,
    templateId: r.template || "modern",
    createdAt: new Date(r.createdAt).getTime(),
    updatedAt: new Date(r.updatedAt).getTime(),
    sourceType: snapshot.latestUpload ? "uploaded" : "built",
    theme,
    sectionOrder: storedOrder,
    hiddenSections: Array.isArray(r.hiddenSections) ? (r.hiddenSections as string[]) : [],
    sectionTitles: (r.sectionTitles as Record<string, string>) || {},
    customSections: visibleCustomSections,
    personal: {
      fullName: p?.fullName || "",
      jobTitle: p?.professionalTitle || r.targetRole || "",
      email: p?.email || "",
      phone: p?.phone || "",
      location: p?.location || "",
      website: p?.portfolio || "",
      linkedin: p?.linkedin || "",
      github: p?.github || "",
      photoUrl: r.photoUrl || undefined,
    },
    summary: r.professionalSummary || "",
    experience: snapshot.experiences.map((e) => {
      const bullets = Array.isArray(e.bulletPoints) && e.bulletPoints.length > 0
        ? e.bulletPoints
        : (e.description || "")
            .split("\n")
            .map((line) => line.replace(/^[•\-*]\s*/, "").trim())
            .filter(Boolean);
      return {
        id: e.id,
        jobTitle: e.jobTitle,
        company: e.company,
        location: e.location || "",
        startDate: formatDateIso(e.startDate),
        endDate: e.currentlyWorking ? "Present" : formatDateIso(e.endDate),
        isCurrent: Boolean(e.currentlyWorking),
        employmentType: e.employmentType || (isInternshipEntry(e) ? "Internship" : "Full-time"),
        description: e.description || "",
        bullets,
      };
    }),
    education: snapshot.education.map((ed) => ({
      id: ed.id,
      institution: ed.institution,
      degree: ed.degree,
      fieldOfStudy: ed.fieldOfStudy || "",
      startDate: formatDateIso(ed.startDate),
      endDate: formatDateIso(ed.endDate),
      isCurrent: false,
      details: [ed.gpa ? `CGPA: ${ed.gpa}` : "", ed.honors || ed.relevantCoursework || ""].filter(Boolean).join(" · "),
    })),
    projects: snapshot.projects.map((pr) => {
      const bullets = Array.isArray(pr.bulletPoints) && pr.bulletPoints.length > 0
        ? pr.bulletPoints
        : (pr.description || "")
            .split("\n")
            .map((line) => line.replace(/^[•\-*]\s*/, "").trim())
            .filter(Boolean);
      const technologies = (pr.technologies || "")
        .split(/[,;]/)
        .map((t) => t.trim())
        .filter(Boolean);
      return {
        id: pr.id,
        title: pr.name,
        role: "",
        link: pr.projectUrl || pr.githubUrl || "",
        startDate: "",
        endDate: formatDateIso(pr.projectDate),
        isOngoing: false,
        description: pr.description || "",
        bullets,
        technologies,
      };
    }),
    skills: skillGroups,
    certifications: snapshot.certifications.map((c) => ({
      id: c.id,
      name: c.name,
      issuer: c.issuer || "",
      date: formatDateIso(c.issueDate),
      link: c.credentialUrl || "",
    })),
    languages,
    achievements: snapshot.achievements.map((a) => ({
      id: a.id,
      title: a.title,
      date: formatDateIso(a.achievementDate),
      description: a.description || "",
    })),
    interests: typeof interestsSec?.content === "string" ? interestsSec.content : "",
    references,
  };
}

export async function createResumeVersionSnapshot(input: {
  resumeId: string;
  label: string;
  changeDescription: string;
  userId?: string | null;
}) {
  const snapshot = await getResumeSnapshot(input.resumeId);
  if (!snapshot) return null;

  const existing = await db
    .select({ versionNumber: resumeVersions.versionNumber })
    .from(resumeVersions)
    .where(eq(resumeVersions.resumeId, input.resumeId))
    .orderBy(desc(resumeVersions.versionNumber))
    .limit(1);

  const nextVersionNumber = (existing[0]?.versionNumber ?? 0) + 1;
  const builder = snapshotToBuilderResume(snapshot);

  const [created] = await db
    .insert(resumeVersions)
    .values({
      resumeId: input.resumeId,
      versionNumber: nextVersionNumber,
      label: input.label.slice(0, 255),
      changeDescription: input.changeDescription.slice(0, 1000),
      snapshot: JSON.stringify({ snapshot, builder }),
      createdBy: input.userId ?? null,
    })
    .returning();

  return created;
}
