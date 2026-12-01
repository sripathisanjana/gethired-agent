import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  achievements,
  certifications,
  education,
  experiences,
  personalInformation,
  projects,
  resumes,
  resumeVersions,
  skills,
} from "@/db/schema";
import {
  ALLOWED_TEMPLATE_IDS,
  normalizeThemePayload,
  type SupportedOperation,
  type SupportedSection,
} from "@/modules/ai-assistant/ai-assistant.schemas";
import {
  getResumeSnapshot,
  nextMonotonicTimestamp,
  snapshotToBuilderResume,
  type BuilderResumePayload,
} from "@/services/resume-snapshot";
import {
  inferSkillCategoryFromName,
  normalizeSkillCategory,
} from "@/types/canonical-resume";

function parseOptionalDate(val: unknown): Date | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  const s = String(val).trim();
  if (!s || /^present|current$/i.test(s)) return null;
  if (/^\d{4}-\d{2}$/.test(s)) {
    const d = new Date(`${s}-01T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function asStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  if (typeof val === "string") {
    return val
      .split(/\r?\n|,/)
      .map((v) => v.replace(/^[•\-*]\s*/, "").trim())
      .filter(Boolean);
  }
  return [];
}

function resolveTargetItem<T extends { id: string }>(
  list: T[],
  targetId: string | null | undefined,
  prefix: string
): T | undefined {
  if (!targetId) return list[0];
  const byUuid = list.find((item) => item.id === targetId);
  if (byUuid) return byUuid;
  const match = targetId.match(new RegExp(`^${prefix}_(\\d+)$`, "i"));
  if (match) {
    const idx = Number(match[1]) - 1;
    if (idx >= 0 && idx < list.length) return list[idx];
  }
  return undefined;
}

function extractSkillNamesFromChanges(changes: Record<string, unknown>): string[] {
  const nestedSkills =
    changes.skills && typeof changes.skills === "object" && !Array.isArray(changes.skills)
      ? (changes.skills as { skills?: unknown[]; items?: unknown[]; name?: unknown })
      : null;

  const fromDirectSkills = Array.isArray(changes.skills)
    ? changes.skills.map(String)
    : typeof changes.skills === "string"
      ? asStringArray(changes.skills)
      : nestedSkills
        ? [
            ...(Array.isArray(nestedSkills.skills) ? nestedSkills.skills.map(String) : []),
            ...(Array.isArray(nestedSkills.items) ? nestedSkills.items.map(String) : []),
            ...(typeof nestedSkills.name === "string" ? [nestedSkills.name] : []),
          ]
        : [];

  const fromGroups = Array.isArray(changes.groups)
    ? (changes.groups as Array<{ skills?: unknown[] }>).flatMap((g) =>
        Array.isArray(g?.skills) ? g.skills.map(String) : []
      )
    : [];

  const hasArrayPayload =
    Array.isArray(changes.skills) ||
    Array.isArray(changes.add) ||
    Array.isArray(changes.groups) ||
    Boolean(nestedSkills);

  // If a list/nested object is present, `changes.name` represents category/group name, not a skill item.
  const singleName = !hasArrayPayload && typeof changes.name === "string" ? [changes.name] : [];

  return [
    ...fromDirectSkills,
    ...(Array.isArray(changes.add) ? changes.add.map(String) : []),
    ...singleName,
    ...fromGroups,
  ]
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveExplicitSkillCategory(changes: Record<string, unknown>): string | null {
  if (typeof changes.category === "string" && changes.category.trim()) return changes.category.trim();
  if (typeof changes.groupName === "string" && changes.groupName.trim()) return changes.groupName.trim();
  if (changes.skills && typeof changes.skills === "object" && !Array.isArray(changes.skills)) {
    const nested = changes.skills as { category?: unknown; groupName?: unknown; name?: unknown; skills?: unknown[]; items?: unknown[] };
    if (typeof nested.category === "string" && nested.category.trim()) return nested.category.trim();
    if (typeof nested.groupName === "string" && nested.groupName.trim()) return nested.groupName.trim();
    if ((Array.isArray(nested.skills) || Array.isArray(nested.items)) && typeof nested.name === "string" && nested.name.trim()) {
      return nested.name.trim();
    }
  }
  const hasArrayPayload = Array.isArray(changes.skills) || Array.isArray(changes.add);
  if (hasArrayPayload && typeof changes.name === "string" && changes.name.trim()) {
    return changes.name.trim();
  }
  return null;
}

function mergeSkillNames(existing: string[], additions: string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const s of [...existing, ...additions]) {
    const clean = s.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(clean);
  }
  return merged;
}

export function extractSectionSnapshot(builder: BuilderResumePayload, section: SupportedSection): unknown {
  switch (section) {
    case "personal":
      return builder.personal;
    case "summary":
      return builder.summary;
    case "skills":
      return builder.skills;
    case "experience":
      return builder.experience.filter((e) => !/intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`));
    case "internships":
      return builder.experience.filter((e) => /intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`));
    case "education":
      return builder.education;
    case "projects":
      return builder.projects;
    case "certifications":
      return builder.certifications;
    case "languages":
      return builder.languages;
    case "achievements":
      return builder.achievements;
    case "interests":
      return builder.interests;
    case "references":
      return builder.references;
    case "publications":
    case "volunteer":
    case "leadership":
      return builder.customSections.find((c) => c.id === section || c.title.toLowerCase().includes(section)) || null;
    case "customSections":
      return builder.customSections;
    case "template":
      return { templateId: builder.templateId };
    case "theme":
      return builder.theme;
  }
}

export function computeProposedPreview(
  builder: BuilderResumePayload,
  section: SupportedSection,
  operation: SupportedOperation,
  targetId: string | null | undefined,
  changes: Record<string, unknown>
): { existingContent: unknown; proposedContent: unknown } {
  const existingContent = extractSectionSnapshot(builder, section);

  if (section === "personal") {
    return {
      existingContent,
      proposedContent: { ...builder.personal, ...changes },
    };
  }
  if (section === "summary") {
    const nextSummary = operation === "remove" ? "" : String(changes.summary ?? builder.summary);
    return { existingContent, proposedContent: nextSummary };
  }
  if (section === "template") {
    return {
      existingContent,
      proposedContent: { templateId: String(changes.templateId || builder.templateId) },
    };
  }
  if (section === "theme") {
    if (operation === "remove") {
      const nextTheme = { ...builder.theme } as Record<string, unknown>;
      const keys = Object.keys(changes);
      if (keys.length === 0) {
        delete nextTheme.headingColor;
        delete nextTheme.nameColor;
        delete nextTheme.textColor;
        delete nextTheme.headingFont;
      } else {
        for (const k of keys) delete nextTheme[k];
      }
      return { existingContent, proposedContent: nextTheme };
    }
    const normalizedPatch = normalizeThemePayload(changes);
    return {
      existingContent,
      proposedContent: { ...builder.theme, ...normalizedPatch },
    };
  }
  if (section === "interests") {
    const nextInterests = operation === "remove" ? "" : String(changes.interests ?? builder.interests);
    return { existingContent, proposedContent: nextInterests };
  }
  if (section === "skills") {
    const currentFlat = builder.skills.flatMap((g) => g.skills);
    if (operation === "add") {
      const merged = mergeSkillNames(currentFlat, extractSkillNamesFromChanges(changes));
      return { existingContent: currentFlat, proposedContent: merged };
    }
    if (operation === "remove") {
      const toRemove = new Set(
        [
          ...(Array.isArray(changes.skills) ? changes.skills.map(String) : []),
          ...(Array.isArray(changes.remove) ? changes.remove.map(String) : []),
          ...(typeof changes.name === "string" ? [changes.name] : []),
        ].map((s) => s.trim().toLowerCase())
      );
      return {
        existingContent: currentFlat,
        proposedContent: currentFlat.filter((s) => !toRemove.has(s.toLowerCase())),
      };
    }
    if (operation === "update" || operation === "replace") {
      // Never discard existing skills across categories unless explicitly listed in `changes.remove`.
      const toRemove = new Set(
        (Array.isArray(changes.remove) ? changes.remove.map(String) : []).map((s) => s.trim().toLowerCase())
      );
      const base = currentFlat.filter((s) => !toRemove.has(s.toLowerCase()));
      const additions = extractSkillNamesFromChanges(changes);
      const merged = additions.length > 0 ? mergeSkillNames(base, additions) : base;
      return { existingContent: currentFlat, proposedContent: merged };
    }
  }

  if (section === "experience" || section === "internships") {
    const list = extractSectionSnapshot(builder, section) as BuilderResumePayload["experience"];
    if (operation === "add") {
      return { existingContent: list, proposedContent: [...list, changes] };
    }
    if (operation === "remove") {
      const target = resolveTargetItem(list, targetId, section === "internships" ? "intern" : "exp");
      return {
        existingContent: target || list,
        proposedContent: target ? list.filter((i) => i.id !== target.id) : list,
      };
    }
    if (operation === "update" || operation === "replace") {
      const target = resolveTargetItem(list, targetId, section === "internships" ? "intern" : "exp");
      return {
        existingContent: target || list,
        proposedContent: target ? { ...target, ...changes } : changes,
      };
    }
    return { existingContent: list, proposedContent: changes };
  }

  if (section === "projects") {
    const list = builder.projects;
    if (operation === "add") return { existingContent: list, proposedContent: [...list, changes] };
    const target = resolveTargetItem(list, targetId, "proj");
    if (operation === "remove") {
      return { existingContent: target || list, proposedContent: target ? list.filter((i) => i.id !== target.id) : list };
    }
    if (operation === "update") {
      return { existingContent: target || list, proposedContent: target ? { ...target, ...changes } : changes };
    }
    return { existingContent: list, proposedContent: changes };
  }

  if (section === "education") {
    const list = builder.education;
    if (operation === "add") return { existingContent: list, proposedContent: [...list, changes] };
    const target = resolveTargetItem(list, targetId, "edu");
    if (operation === "remove") {
      return { existingContent: target || list, proposedContent: target ? list.filter((i) => i.id !== target.id) : list };
    }
    if (operation === "update") {
      return { existingContent: target || list, proposedContent: target ? { ...target, ...changes } : changes };
    }
    return { existingContent: list, proposedContent: changes };
  }

  if (section === "certifications" || section === "achievements" || section === "languages" || section === "references") {
    const list = existingContent as Array<{ id: string }>;
    if (operation === "add") return { existingContent: list, proposedContent: [...list, changes] };
    const prefix = section === "certifications" ? "cert" : section === "achievements" ? "ach" : section === "languages" ? "lang" : "ref";
    const target = resolveTargetItem(list, targetId, prefix);
    if (operation === "remove") {
      return { existingContent: target || list, proposedContent: target ? list.filter((i) => i.id !== target.id) : list };
    }
    if (operation === "update") {
      return { existingContent: target || list, proposedContent: target ? { ...target, ...changes } : changes };
    }
    return { existingContent: list, proposedContent: changes };
  }

  // publications, volunteer, leadership, customSections
  if (Array.isArray(existingContent)) {
    const list = existingContent as Array<{ id?: string }>;
    if (operation === "add") return { existingContent: list, proposedContent: [...list, changes] };
    const target = list.find((c) => c?.id === targetId) ?? list[0];
    if (operation === "remove") {
      return {
        existingContent: target || list,
        proposedContent: target ? list.filter((c) => c !== target) : list,
      };
    }
    if (operation === "update") {
      return {
        existingContent: target || list,
        proposedContent: target ? { ...target, ...changes } : changes,
      };
    }
    return { existingContent: list, proposedContent: changes };
  }

  return {
    existingContent,
    proposedContent: operation === "remove" ? null : { ...(typeof existingContent === "object" && existingContent ? existingContent : {}), ...changes },
  };
}

export async function applyResumeMutationAndVersion(input: {
  resumeId: string;
  userId: string;
  section: SupportedSection;
  operation: SupportedOperation;
  targetId?: string | null;
  changes: Record<string, unknown>;
  explanation: string;
}) {
  const { resumeId, userId, section, operation, targetId, changes, explanation } = input;

  await db.transaction(async (tx) => {
    const [resumeRow] = await tx
      .select()
      .from(resumes)
      .where(and(eq(resumes.id, resumeId), eq(resumes.userId, userId)))
      .limit(1);

    if (!resumeRow) throw new Error("RESUME_NOT_FOUND");

    const customList = Array.isArray(resumeRow.customSections)
      ? ([...(resumeRow.customSections as Array<Record<string, unknown>>)])
      : [];
    const sectionOrder = Array.isArray(resumeRow.sectionOrder) && (resumeRow.sectionOrder as string[]).length > 0
      ? ([...(resumeRow.sectionOrder as string[])])
      : ["personal", "summary", "experience", "education", "skills", "projects"];
    const canonical = resumeRow.canonicalResume && typeof resumeRow.canonicalResume === "object"
      ? structuredClone(resumeRow.canonicalResume as Record<string, any>)
      : {};

    if (section === "personal") {
      const [existing] = await tx
        .select()
        .from(personalInformation)
        .where(eq(personalInformation.resumeId, resumeId))
        .limit(1);

      const updateFields: Record<string, unknown> = { updatedAt: new Date() };
      if (typeof changes.fullName === "string") updateFields.fullName = changes.fullName.trim() || null;
      if (typeof changes.jobTitle === "string") updateFields.professionalTitle = changes.jobTitle.trim() || null;
      if (typeof changes.email === "string") updateFields.email = changes.email.trim().toLowerCase() || null;
      if (typeof changes.phone === "string") updateFields.phone = changes.phone.trim() || null;
      if (typeof changes.location === "string") updateFields.location = changes.location.trim() || null;
      if (typeof changes.website === "string") updateFields.portfolio = changes.website.trim() || null;
      if (typeof changes.linkedin === "string") updateFields.linkedin = changes.linkedin.trim() || null;
      if (typeof changes.github === "string") updateFields.github = changes.github.trim() || null;

      if (existing) {
        await tx.update(personalInformation).set(updateFields).where(eq(personalInformation.id, existing.id));
      } else {
        await tx.insert(personalInformation).values({ resumeId, ...updateFields });
      }
      if (typeof changes.jobTitle === "string") {
        await tx.update(resumes).set({ targetRole: changes.jobTitle.trim() || null }).where(eq(resumes.id, resumeId));
      }
    } else if (section === "summary") {
      const nextSummary = operation === "remove" ? null : String(changes.summary ?? "").trim() || null;
      await tx
        .update(resumes)
        .set({ professionalSummary: nextSummary, updatedAt: new Date() })
        .where(eq(resumes.id, resumeId));
      canonical.professional_summary = {
        ...(canonical.professional_summary || {}),
        raw_text: nextSummary,
      };
    } else if (section === "template") {
      const templateId = String(changes.templateId || "").trim().toLowerCase();
      if (!ALLOWED_TEMPLATE_IDS.includes(templateId as (typeof ALLOWED_TEMPLATE_IDS)[number])) {
        throw new Error(`Unsupported templateId "${templateId}".`);
      }
      await tx.update(resumes).set({ template: templateId, updatedAt: new Date() }).where(eq(resumes.id, resumeId));
    } else if (section === "theme") {
      const currentTheme =
        resumeRow.theme && typeof resumeRow.theme === "object"
          ? { ...(resumeRow.theme as Record<string, unknown>) }
          : {
              primaryColor: resumeRow.accentColor || "#0284c7",
              fontFamily: resumeRow.bodyFont || "Plus Jakarta Sans",
            };
      let nextTheme: Record<string, unknown>;
      if (operation === "remove") {
        nextTheme = { ...currentTheme };
        const keys = Object.keys(changes);
        if (keys.length === 0) {
          delete nextTheme.headingColor;
          delete nextTheme.nameColor;
          delete nextTheme.textColor;
          delete nextTheme.headingFont;
        } else {
          for (const k of keys) delete nextTheme[k];
        }
      } else {
        const normalizedPatch = normalizeThemePayload(changes);
        nextTheme = { ...currentTheme, ...normalizedPatch };
      }
      await tx
        .update(resumes)
        .set({
          theme: nextTheme,
          accentColor:
            typeof nextTheme.primaryColor === "string"
              ? nextTheme.primaryColor
              : resumeRow.accentColor,
          bodyFont:
            typeof nextTheme.fontFamily === "string"
              ? nextTheme.fontFamily
              : resumeRow.bodyFont,
          headingFont:
            typeof nextTheme.headingFont === "string"
              ? nextTheme.headingFont
              : typeof nextTheme.fontFamily === "string"
                ? nextTheme.fontFamily
                : resumeRow.headingFont,
          updatedAt: new Date(),
        })
        .where(eq(resumes.id, resumeId));
    } else if (section === "skills") {
      const currentSkills = await tx
        .select()
        .from(skills)
        .where(eq(skills.resumeId, resumeId))
        .orderBy(asc(skills.displayOrder));

      if (operation === "add") {
        const names = extractSkillNamesFromChanges(changes);
        const existingSet = new Set(currentSkills.map((s) => s.name.toLowerCase()));
        let order = currentSkills.length;
        const explicitCat = resolveExplicitSkillCategory(changes);
        for (const name of names) {
          if (existingSet.has(name.toLowerCase())) continue;
          existingSet.add(name.toLowerCase());
          const category = explicitCat
            ? normalizeSkillCategory(explicitCat)
            : inferSkillCategoryFromName(name);
          await tx.insert(skills).values({ resumeId, name, category, displayOrder: order++ });
        }
      } else if (operation === "remove") {
        const hasRemoveArray = Array.isArray(changes.skills) || Array.isArray(changes.remove);
        const toRemove = new Set(
          [
            ...(Array.isArray(changes.skills) ? changes.skills.map(String) : []),
            ...(Array.isArray(changes.remove) ? changes.remove.map(String) : []),
            ...(!hasRemoveArray && typeof changes.name === "string" ? [changes.name] : []),
          ].map((s) => s.trim().toLowerCase())
        );
        for (const row of currentSkills) {
          if (row.id === targetId || toRemove.has(row.name.toLowerCase())) {
            await tx.delete(skills).where(and(eq(skills.id, row.id), eq(skills.resumeId, resumeId)));
          }
        }
      } else if (operation === "update" || operation === "replace") {
        // Preserve existing skills across every category unless explicitly listed in `changes.remove`.
        const toRemove = new Set(
          (Array.isArray(changes.remove) ? changes.remove.map(String) : []).map((s) => s.trim().toLowerCase())
        );
        const remainingSet = new Set<string>();
        let order = 0;
        for (const row of currentSkills) {
          if (toRemove.has(row.name.toLowerCase())) {
            await tx.delete(skills).where(and(eq(skills.id, row.id), eq(skills.resumeId, resumeId)));
          } else {
            remainingSet.add(row.name.toLowerCase());
            order = Math.max(order, row.displayOrder + 1);
          }
        }

        const explicitCat = resolveExplicitSkillCategory(changes);

        if (Array.isArray(changes.groups)) {
          for (const g of changes.groups as Array<{ name?: string; id?: string; skills?: string[] }>) {
            const cat = normalizeSkillCategory(g.name || g.id || "miscellaneous");
            for (const sName of g.skills || []) {
              const trimmed = String(sName).trim();
              if (!trimmed || remainingSet.has(trimmed.toLowerCase())) continue;
              remainingSet.add(trimmed.toLowerCase());
              await tx.insert(skills).values({ resumeId, name: trimmed, category: cat, displayOrder: order++ });
            }
          }
        } else {
          for (const name of extractSkillNamesFromChanges(changes)) {
            if (remainingSet.has(name.toLowerCase())) continue;
            remainingSet.add(name.toLowerCase());
            const category = explicitCat
              ? normalizeSkillCategory(explicitCat)
              : inferSkillCategoryFromName(name);
            await tx.insert(skills).values({ resumeId, name, category, displayOrder: order++ });
          }
        }
      }
    } else if (section === "experience" || section === "internships") {
      const allExps = await tx
        .select()
        .from(experiences)
        .where(eq(experiences.resumeId, resumeId))
        .orderBy(asc(experiences.displayOrder));
      const isInternSection = section === "internships";
      const scoped = allExps.filter((e) =>
        isInternSection
          ? /intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`)
          : !/intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`)
      );

      if (operation === "add") {
        const bullets = asStringArray(changes.bullets);
        const description =
          typeof changes.description === "string" && changes.description.trim()
            ? changes.description.trim()
            : bullets.join("\n");
        await tx.insert(experiences).values({
          resumeId,
          jobTitle: String(changes.jobTitle || (isInternSection ? "Software Intern" : "Software Engineer")).trim(),
          company: String(changes.company || "Company").trim(),
          location: typeof changes.location === "string" ? changes.location.trim() || null : null,
          startDate: parseOptionalDate(changes.startDate),
          endDate: changes.isCurrent ? null : parseOptionalDate(changes.endDate),
          currentlyWorking: Boolean(changes.isCurrent),
          description: description || null,
          bulletPoints: bullets,
          employmentType: isInternSection ? "Internship" : String(changes.employmentType || "Full-time"),
          displayOrder: allExps.length,
        });
        if (isInternSection && !sectionOrder.includes("internships")) {
          sectionOrder.splice(Math.min(3, sectionOrder.length), 0, "internships");
        }
      } else if (operation === "update" || operation === "replace") {
        const target = resolveTargetItem(scoped, targetId, isInternSection ? "intern" : "exp");
        if (target) {
          const bullets = changes.bullets !== undefined ? asStringArray(changes.bullets) : target.bulletPoints || [];
          const nextDesc =
            typeof changes.description === "string"
              ? changes.description.trim()
              : changes.bullets !== undefined
                ? bullets.join("\n")
                : target.description;
          await tx
            .update(experiences)
            .set({
              jobTitle: typeof changes.jobTitle === "string" ? changes.jobTitle.trim() : target.jobTitle,
              company: typeof changes.company === "string" ? changes.company.trim() : target.company,
              location: typeof changes.location === "string" ? changes.location.trim() || null : target.location,
              startDate: changes.startDate !== undefined ? parseOptionalDate(changes.startDate) : target.startDate,
              endDate:
                changes.isCurrent === true
                  ? null
                  : changes.endDate !== undefined
                    ? parseOptionalDate(changes.endDate)
                    : target.endDate,
              currentlyWorking:
                changes.isCurrent !== undefined ? Boolean(changes.isCurrent) : target.currentlyWorking,
              description: nextDesc ?? null,
              bulletPoints: bullets,
              updatedAt: new Date(),
            })
            .where(and(eq(experiences.id, target.id), eq(experiences.resumeId, resumeId)));
        }
      } else if (operation === "remove") {
        const target = resolveTargetItem(scoped, targetId, isInternSection ? "intern" : "exp");
        if (target) {
          await tx.delete(experiences).where(and(eq(experiences.id, target.id), eq(experiences.resumeId, resumeId)));
        }
      }
    } else if (section === "projects") {
      const rows = await tx
        .select()
        .from(projects)
        .where(eq(projects.resumeId, resumeId))
        .orderBy(asc(projects.displayOrder));

      if (operation === "add") {
        const bullets = asStringArray(changes.bullets);
        const techs = Array.isArray(changes.technologies)
          ? changes.technologies.map(String).join(", ")
          : typeof changes.technologies === "string"
            ? changes.technologies
            : null;
        await tx.insert(projects).values({
          resumeId,
          name: String(changes.title || changes.name || "Untitled Project").trim(),
          description: typeof changes.description === "string" ? changes.description.trim() || null : bullets.join("\n") || null,
          technologies: techs,
          bulletPoints: bullets,
          projectUrl: typeof changes.link === "string" ? changes.link.trim() || null : null,
          projectDate: parseOptionalDate(changes.endDate || changes.startDate),
          displayOrder: rows.length,
        });
      } else if (operation === "update") {
        const target = resolveTargetItem(rows, targetId, "proj");
        if (target) {
          const bullets = changes.bullets !== undefined ? asStringArray(changes.bullets) : target.bulletPoints || [];
          const techs =
            changes.technologies !== undefined
              ? Array.isArray(changes.technologies)
                ? changes.technologies.map(String).join(", ")
                : String(changes.technologies)
              : target.technologies;
          await tx
            .update(projects)
            .set({
              name: typeof changes.title === "string" ? changes.title.trim() : target.name,
              description:
                typeof changes.description === "string"
                  ? changes.description.trim()
                  : changes.bullets !== undefined
                    ? bullets.join("\n")
                    : target.description,
              technologies: techs,
              bulletPoints: bullets,
              projectUrl: typeof changes.link === "string" ? changes.link.trim() || null : target.projectUrl,
              updatedAt: new Date(),
            })
            .where(and(eq(projects.id, target.id), eq(projects.resumeId, resumeId)));
        }
      } else if (operation === "remove") {
        const target = resolveTargetItem(rows, targetId, "proj");
        if (target) {
          await tx.delete(projects).where(and(eq(projects.id, target.id), eq(projects.resumeId, resumeId)));
        }
      }
    } else if (section === "education") {
      const rows = await tx
        .select()
        .from(education)
        .where(eq(education.resumeId, resumeId))
        .orderBy(asc(education.displayOrder));
      if (operation === "add") {
        await tx.insert(education).values({
          resumeId,
          institution: String(changes.institution || "University").trim(),
          degree: String(changes.degree || "Degree").trim(),
          fieldOfStudy: typeof changes.fieldOfStudy === "string" ? changes.fieldOfStudy.trim() || null : null,
          startDate: parseOptionalDate(changes.startDate),
          endDate: parseOptionalDate(changes.endDate),
          honors: typeof changes.details === "string" ? changes.details.trim() || null : null,
          displayOrder: rows.length,
        });
      } else if (operation === "update") {
        const target = resolveTargetItem(rows, targetId, "edu");
        if (target) {
          await tx
            .update(education)
            .set({
              institution: typeof changes.institution === "string" ? changes.institution.trim() : target.institution,
              degree: typeof changes.degree === "string" ? changes.degree.trim() : target.degree,
              fieldOfStudy: typeof changes.fieldOfStudy === "string" ? changes.fieldOfStudy.trim() || null : target.fieldOfStudy,
              startDate: changes.startDate !== undefined ? parseOptionalDate(changes.startDate) : target.startDate,
              endDate: changes.endDate !== undefined ? parseOptionalDate(changes.endDate) : target.endDate,
              honors: typeof changes.details === "string" ? changes.details.trim() || null : target.honors,
              updatedAt: new Date(),
            })
            .where(and(eq(education.id, target.id), eq(education.resumeId, resumeId)));
        }
      } else if (operation === "remove") {
        const target = resolveTargetItem(rows, targetId, "edu");
        if (target) {
          await tx.delete(education).where(and(eq(education.id, target.id), eq(education.resumeId, resumeId)));
        }
      }
    } else if (section === "certifications") {
      const rows = await tx
        .select()
        .from(certifications)
        .where(eq(certifications.resumeId, resumeId))
        .orderBy(asc(certifications.displayOrder));
      if (operation === "add") {
        await tx.insert(certifications).values({
          resumeId,
          name: String(changes.name || "Certification").trim(),
          issuer: typeof changes.issuer === "string" ? changes.issuer.trim() || null : null,
          issueDate: parseOptionalDate(changes.date),
          credentialUrl: typeof changes.link === "string" ? changes.link.trim() || null : null,
          displayOrder: rows.length,
        });
        if (!sectionOrder.includes("certifications")) sectionOrder.push("certifications");
      } else if (operation === "update") {
        const target = resolveTargetItem(rows, targetId, "cert");
        if (target) {
          await tx
            .update(certifications)
            .set({
              name: typeof changes.name === "string" ? changes.name.trim() : target.name,
              issuer: typeof changes.issuer === "string" ? changes.issuer.trim() || null : target.issuer,
              issueDate: changes.date !== undefined ? parseOptionalDate(changes.date) : target.issueDate,
              credentialUrl: typeof changes.link === "string" ? changes.link.trim() || null : target.credentialUrl,
              updatedAt: new Date(),
            })
            .where(and(eq(certifications.id, target.id), eq(certifications.resumeId, resumeId)));
        }
      } else if (operation === "remove") {
        const target = resolveTargetItem(rows, targetId, "cert");
        if (target) {
          await tx.delete(certifications).where(and(eq(certifications.id, target.id), eq(certifications.resumeId, resumeId)));
        }
      }
    } else if (section === "achievements") {
      const rows = await tx
        .select()
        .from(achievements)
        .where(eq(achievements.resumeId, resumeId))
        .orderBy(asc(achievements.displayOrder));
      if (operation === "add") {
        await tx.insert(achievements).values({
          resumeId,
          type: "other",
          title: String(changes.title || "Achievement").trim(),
          achievementDate: parseOptionalDate(changes.date),
          description: typeof changes.description === "string" ? changes.description.trim() || null : null,
          displayOrder: rows.length,
        });
        if (!sectionOrder.includes("achievements")) sectionOrder.push("achievements");
      } else if (operation === "update") {
        const target = resolveTargetItem(rows, targetId, "ach");
        if (target) {
          await tx
            .update(achievements)
            .set({
              title: typeof changes.title === "string" ? changes.title.trim() : target.title,
              achievementDate: changes.date !== undefined ? parseOptionalDate(changes.date) : target.achievementDate,
              description: typeof changes.description === "string" ? changes.description.trim() || null : target.description,
              updatedAt: new Date(),
            })
            .where(and(eq(achievements.id, target.id), eq(achievements.resumeId, resumeId)));
        }
      } else if (operation === "remove") {
        const target = resolveTargetItem(rows, targetId, "ach");
        if (target) {
          await tx.delete(achievements).where(and(eq(achievements.id, target.id), eq(achievements.resumeId, resumeId)));
        }
      }
    } else if (section === "languages") {
      const langs: Array<{ id: string; language: string; proficiency: string }> = Array.isArray(canonical.languages)
        ? [...canonical.languages]
        : [];
      if (operation === "add") {
        langs.push({
          id: `lang-${Date.now()}`,
          language: String(changes.language || "").trim(),
          proficiency: String(changes.proficiency || "Professional"),
        });
        if (!sectionOrder.includes("languages")) sectionOrder.push("languages");
      } else if (operation === "update") {
        const idx = targetId ? langs.findIndex((l) => l.id === targetId) : 0;
        if (idx >= 0 && langs[idx]) {
          langs[idx] = {
            ...langs[idx],
            language: typeof changes.language === "string" ? changes.language : langs[idx].language,
            proficiency: typeof changes.proficiency === "string" ? changes.proficiency : langs[idx].proficiency,
          };
        }
      } else if (operation === "remove") {
        const filtered = langs.filter((l) => l.id !== targetId && l.language.toLowerCase() !== String(changes.language || "").toLowerCase());
        canonical.languages = filtered;
      }
      if (operation !== "remove") canonical.languages = langs;
    } else if (section === "interests") {
      const idx = customList.findIndex((c) => c?.id === "section-interests");
      const content = operation === "remove" ? "" : String(changes.interests ?? "").trim();
      if (idx >= 0) {
        customList[idx] = { id: "section-interests", title: "Interests", content, items: [] };
      } else if (content) {
        customList.push({ id: "section-interests", title: "Interests", content, items: [] });
        if (!sectionOrder.includes("interests")) sectionOrder.push("interests");
      }
    } else if (section === "references") {
      const idx = customList.findIndex((c) => c?.id === "section-references");
      let refs: Array<Record<string, unknown>> = [];
      if (idx >= 0 && typeof customList[idx]?.content === "string") {
        try {
          refs = JSON.parse(customList[idx].content as string);
        } catch {
          refs = [];
        }
      }
      if (operation === "add") {
        refs.push({ id: `ref-${Date.now()}`, ...changes });
        if (!sectionOrder.includes("references")) sectionOrder.push("references");
      } else if (operation === "remove") {
        refs = refs.filter((r) => r.id !== targetId);
      } else if (operation === "update" && refs[0]) {
        const matchIdx = targetId ? refs.findIndex((r) => r.id === targetId) : 0;
        if (matchIdx >= 0) refs[matchIdx] = { ...refs[matchIdx], ...changes };
      }
      const nextEntry = { id: "section-references", title: "References", content: JSON.stringify(refs), items: [] };
      if (idx >= 0) customList[idx] = nextEntry;
      else customList.push(nextEntry);
    } else if (
      section === "publications" ||
      section === "volunteer" ||
      section === "leadership" ||
      section === "customSections"
    ) {
      const secId =
        section === "customSections"
          ? String(changes.id || targetId || `custom-${Date.now()}`)
          : section;
      const defaultTitle =
        section === "publications"
          ? "Publications"
          : section === "volunteer"
            ? "Volunteer Experience"
            : section === "leadership"
              ? "Leadership Experience"
              : String(changes.title || "Custom Section");
      const idx = customList.findIndex((c) => c?.id === secId);

      if (operation === "remove") {
        if (idx >= 0) customList.splice(idx, 1);
      } else {
        const existingItem = idx >= 0 ? customList[idx] : { id: secId, title: defaultTitle, content: "", items: [] };
        const nextItems =
          operation === "add" && Array.isArray(existingItem.items) && Array.isArray(changes.items)
            ? [...(existingItem.items as string[]), ...changes.items.map(String)]
            : Array.isArray(changes.items)
              ? changes.items.map(String)
              : (existingItem.items as string[] | undefined) || [];
        const updated = {
          id: secId,
          title: typeof changes.title === "string" ? changes.title : String(existingItem.title || defaultTitle),
          content: typeof changes.content === "string" ? changes.content : String(existingItem.content || ""),
          items: nextItems,
        };
        if (idx >= 0) customList[idx] = updated;
        else customList.push(updated);
        if (!sectionOrder.includes(secId)) sectionOrder.push(secId);
      }
    }

    await tx
      .update(resumes)
      .set({
        customSections: customList,
        sectionOrder,
        canonicalResume: canonical,
        updatedAt: nextMonotonicTimestamp(resumeRow.updatedAt),
      })
      .where(eq(resumes.id, resumeId));
  });

  // Create version snapshot after committing the mutation
  const snapshot = await getResumeSnapshot(resumeId);
  if (!snapshot) throw new Error("RESUME_NOT_FOUND");
  const builder = snapshotToBuilderResume(snapshot);

  const existingVersion = await db
    .select({ versionNumber: resumeVersions.versionNumber })
    .from(resumeVersions)
    .where(eq(resumeVersions.resumeId, resumeId))
    .orderBy(desc(resumeVersions.versionNumber))
    .limit(1);

  const nextVersionNumber = (existingVersion[0]?.versionNumber ?? 0) + 1;
  const [version] = await db
    .insert(resumeVersions)
    .values({
      resumeId,
      versionNumber: nextVersionNumber,
      label: explanation.slice(0, 255),
      changeDescription: explanation,
      snapshot: JSON.stringify({ snapshot, builder }),
      createdBy: userId,
    })
    .returning();

  return { snapshot, builder, version };
}

export async function restoreResumeVersionById(input: {
  resumeId: string;
  versionId: string;
  userId: string;
}) {
  const { resumeId, versionId, userId } = input;
  const [version] = await db
    .select()
    .from(resumeVersions)
    .where(and(eq(resumeVersions.id, versionId), eq(resumeVersions.resumeId, resumeId)))
    .limit(1);
  if (!version) return null;

  const parsed = JSON.parse(version.snapshot) as {
    snapshot?: Awaited<ReturnType<typeof getResumeSnapshot>>;
    builder?: BuilderResumePayload;
  };
  const snap = parsed.snapshot;
  if (!snap || !snap.resume) throw new Error("INVALID_VERSION_SNAPSHOT");

  await db.transaction(async (tx) => {
    await tx
      .update(resumes)
      .set({
        name: snap.resume.name,
        targetRole: snap.resume.targetRole ?? null,
        template: snap.resume.template || "modern",
        accentColor: snap.resume.accentColor ?? "#0284c7",
        headingFont: snap.resume.headingFont ?? "Plus Jakarta Sans",
        bodyFont: snap.resume.bodyFont ?? "Plus Jakarta Sans",
        professionalSummary: snap.resume.professionalSummary ?? null,
        customSections: (snap.resume.customSections as unknown[]) || [],
        sectionOrder: (snap.resume.sectionOrder as string[]) || [],
        hiddenSections: (snap.resume.hiddenSections as string[]) || [],
        sectionTitles: (snap.resume.sectionTitles as Record<string, string>) || {},
        theme: (snap.resume.theme as Record<string, unknown>) ?? null,
        canonicalResume: snap.resume.canonicalResume ?? null,
        updatedAt: nextMonotonicTimestamp(snap.resume.updatedAt),
      })
      .where(and(eq(resumes.id, resumeId), eq(resumes.userId, userId)));

    await tx.delete(personalInformation).where(eq(personalInformation.resumeId, resumeId));
    await tx.delete(experiences).where(eq(experiences.resumeId, resumeId));
    await tx.delete(education).where(eq(education.resumeId, resumeId));
    await tx.delete(skills).where(eq(skills.resumeId, resumeId));
    await tx.delete(projects).where(eq(projects.resumeId, resumeId));
    await tx.delete(certifications).where(eq(certifications.resumeId, resumeId));
    await tx.delete(achievements).where(eq(achievements.resumeId, resumeId));

    if (snap.personal) {
      const { id: _id, resumeId: _rid, createdAt: _c, updatedAt: _u, ...rest } = snap.personal;
      await tx.insert(personalInformation).values({ ...rest, resumeId });
    }
    if (snap.experiences?.length) {
      await tx.insert(experiences).values(
        snap.experiences.map(({ id: _id, resumeId: _rid, createdAt: _c, updatedAt: _u, ...rest }) => ({
          ...rest,
          startDate: parseOptionalDate(rest.startDate),
          endDate: parseOptionalDate(rest.endDate),
          resumeId,
        }))
      );
    }
    if (snap.education?.length) {
      await tx.insert(education).values(
        snap.education.map(({ id: _id, resumeId: _rid, createdAt: _c, updatedAt: _u, ...rest }) => ({
          ...rest,
          startDate: parseOptionalDate(rest.startDate),
          endDate: parseOptionalDate(rest.endDate),
          resumeId,
        }))
      );
    }
    if (snap.skills?.length) {
      await tx.insert(skills).values(
        snap.skills.map(({ id: _id, resumeId: _rid, createdAt: _c, updatedAt: _u, ...rest }) => ({
          ...rest,
          resumeId,
        }))
      );
    }
    if (snap.projects?.length) {
      await tx.insert(projects).values(
        snap.projects.map(({ id: _id, resumeId: _rid, createdAt: _c, updatedAt: _u, ...rest }) => ({
          ...rest,
          projectDate: parseOptionalDate(rest.projectDate),
          resumeId,
        }))
      );
    }
    if (snap.certifications?.length) {
      await tx.insert(certifications).values(
        snap.certifications.map(({ id: _id, resumeId: _rid, createdAt: _c, updatedAt: _u, ...rest }) => ({
          ...rest,
          issueDate: parseOptionalDate(rest.issueDate),
          expirationDate: parseOptionalDate(rest.expirationDate),
          resumeId,
        }))
      );
    }
    if (snap.achievements?.length) {
      await tx.insert(achievements).values(
        snap.achievements.map(({ id: _id, resumeId: _rid, createdAt: _c, updatedAt: _u, ...rest }) => ({
          ...rest,
          achievementDate: parseOptionalDate(rest.achievementDate),
          resumeId,
        }))
      );
    }
  });

  const latestSnapshot = await getResumeSnapshot(resumeId);
  if (!latestSnapshot) return null;
  const builder = snapshotToBuilderResume(latestSnapshot);
  return { version, builder };
}
