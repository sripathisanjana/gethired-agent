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
  normalizeSectionName,
  normalizeThemePayload,
  type SupportedOperation,
  type SupportedSection,
} from "@/modules/ai-assistant/ai-assistant.schemas";
import {
  getResumeSnapshot,
  isInternshipEntry,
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

function isWholeSectionRemoval(
  operation: SupportedOperation,
  targetId: string | null | undefined,
  changes: Record<string, unknown>
): boolean {
  if (operation !== "remove") return false;
  if (changes.wholeSection === true) return true;
  if (targetId && targetId.trim()) return false;
  if (hasSubContentRemoveKeys(changes)) return false;
  return Object.keys(changes).length === 0;
}

function resolveSingleSectionOrderKey(
  rawSection: string,
  customSections: Array<{ id?: unknown; title?: unknown }>
): string {
  const trimmed = rawSection.trim();
  const lower = trimmed.toLowerCase();
  const customMatch = customSections.find(
    (c) =>
      String(c?.id || "").toLowerCase() === lower ||
      String(c?.title || "").toLowerCase() === lower
  );
  if (customMatch?.id) return String(customMatch.id);
  const normalized = normalizeSectionName(trimmed);
  if (normalized && VALID_SECTION_ORDER_IDS.has(normalized)) return normalized;
  return trimmed;
}

function computeSectionOrderAndHiddenUpdate(
  existingOrder: string[],
  existingHidden: string[],
  changes: Record<string, unknown>,
  customSections: Array<{ id?: unknown; title?: unknown }>
): { nextOrder: string[]; nextHidden: string[] } {
  const nextOrder = [...existingOrder];
  let nextHidden = [...existingHidden];

  if (typeof changes.addSection === "string" && changes.addSection.trim()) {
    const key = resolveSingleSectionOrderKey(changes.addSection, customSections);
    nextHidden = nextHidden.filter((h) => h !== key);
    if (!nextOrder.includes(key)) {
      const pos = typeof changes.position === "string" ? changes.position : "bottom";
      const anchorRaw = typeof changes.anchorSection === "string" ? changes.anchorSection.trim() : "";
      const anchorKey = anchorRaw ? resolveSingleSectionOrderKey(anchorRaw, customSections) : "";
      const anchorIdx = anchorKey ? nextOrder.indexOf(anchorKey) : -1;
      if (pos === "top") {
        const idx = nextOrder[0] === "personal" ? 1 : 0;
        nextOrder.splice(idx, 0, key);
      } else if ((pos === "before" || pos === "after") && anchorIdx >= 0) {
        nextOrder.splice(pos === "after" ? anchorIdx + 1 : anchorIdx, 0, key);
      } else {
        nextOrder.push(key);
      }
    }
    return { nextOrder, nextHidden };
  }

  if (typeof changes.removeSection === "string" && changes.removeSection.trim()) {
    const key = resolveSingleSectionOrderKey(changes.removeSection, customSections);
    return {
      nextOrder: nextOrder.filter((s) => s !== key),
      nextHidden: nextHidden.filter((h) => h !== key),
    };
  }

  if (typeof changes.hideSection === "string" && changes.hideSection.trim()) {
    const key = resolveSingleSectionOrderKey(changes.hideSection, customSections);
    if (!nextHidden.includes(key)) nextHidden.push(key);
    return { nextOrder, nextHidden };
  }

  if (typeof changes.showSection === "string" && changes.showSection.trim()) {
    const key = resolveSingleSectionOrderKey(changes.showSection, customSections);
    nextHidden = nextHidden.filter((h) => h !== key);
    if (!nextOrder.includes(key)) nextOrder.push(key);
    return { nextOrder, nextHidden };
  }

  if (Array.isArray(changes.hiddenSections)) {
    nextHidden = changes.hiddenSections.map(String).filter(Boolean);
  }

  if (Array.isArray(changes.swapSections) && changes.swapSections.length === 2) {
    const keyA = resolveSingleSectionOrderKey(String(changes.swapSections[0] ?? ""), customSections);
    const keyB = resolveSingleSectionOrderKey(String(changes.swapSections[1] ?? ""), customSections);
    if (keyA && keyB && keyA !== keyB) {
      let idxA = nextOrder.indexOf(keyA);
      if (idxA === -1) {
        nextOrder.push(keyA);
        idxA = nextOrder.length - 1;
      }
      let idxB = nextOrder.indexOf(keyB);
      if (idxB === -1) {
        nextOrder.push(keyB);
        idxB = nextOrder.length - 1;
      }
      const swapped = [...nextOrder];
      swapped[idxA] = keyB;
      swapped[idxB] = keyA;
      return { nextOrder: swapped, nextHidden };
    }
  }

  const rawOrder = changes.sectionOrder ?? changes.order ?? changes.sections;
  if (Array.isArray(rawOrder)) {
    const resolved = resolveSectionOrderTokens(rawOrder, existingOrder, customSections);
    return { nextOrder: resolved, nextHidden };
  }

  return { nextOrder, nextHidden };
}

function asBulletArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((v) => String(v).replace(/^[•\-*]\s*/, "").trim())
      .filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(/\r?\n/)
      .map((v) => v.replace(/^[•\-*]\s*/, "").trim())
      .filter(Boolean);
  }
  return [];
}

function hasSubContentAppendKeys(changes: Record<string, unknown>): boolean {
  return (
    changes.addBullets !== undefined ||
    changes.appendBullets !== undefined ||
    changes.newBullet !== undefined ||
    changes.addItems !== undefined ||
    changes.addDetails !== undefined
  );
}

function hasSubContentRemoveKeys(changes: Record<string, unknown>): boolean {
  return (
    changes.removeBullets !== undefined ||
    changes.removeItems !== undefined ||
    changes.bulletIndex !== undefined
  );
}

function mergeBulletsForUpdate(
  existingBullets: string[],
  changes: Record<string, unknown>,
  operation: SupportedOperation,
  targetMatched: boolean
): { bullets: string[]; modified: boolean } {
  const existing = existingBullets.map((b) => String(b).trim()).filter(Boolean);
  const explicitAddKeys =
    changes.addBullets !== undefined ||
    changes.appendBullets !== undefined ||
    changes.newBullet !== undefined ||
    changes.addItems !== undefined;
  const isAddToTarget =
    operation === "add" &&
    targetMatched &&
    (explicitAddKeys ||
      changes.bullets !== undefined ||
      changes.items !== undefined ||
      typeof changes.description === "string");
  const hasExplicitAdd = explicitAddKeys || isAddToTarget;
  const hasExplicitReplace =
    (operation === "update" || operation === "replace") &&
    !explicitAddKeys &&
    (changes.bullets !== undefined || changes.items !== undefined);
  const hasRemove = hasSubContentRemoveKeys(changes);

  if (!hasExplicitAdd && !hasExplicitReplace && !hasRemove) {
    return { bullets: existing, modified: false };
  }

  let next = hasExplicitReplace
    ? asBulletArray(changes.bullets ?? changes.items)
    : [...existing];

  if (hasRemove) {
    const removals = [
      ...asBulletArray(changes.removeBullets),
      ...asBulletArray(changes.removeItems),
    ].map((s) => s.toLowerCase());
    if (removals.length > 0) {
      const removalSet = new Set(removals);
      next = next.filter((b) => !removalSet.has(b.trim().toLowerCase()));
    }
    if (changes.bulletIndex !== undefined && Number.isInteger(Number(changes.bulletIndex))) {
      const idx = Number(changes.bulletIndex);
      if (idx >= 0 && idx < next.length) {
        next.splice(idx, 1);
      }
    }
  }

  if (hasExplicitAdd) {
    const additions = [
      ...asBulletArray(changes.addBullets),
      ...asBulletArray(changes.appendBullets),
      ...asBulletArray(changes.newBullet),
      ...asBulletArray(changes.addItems),
      ...(isAddToTarget && !explicitAddKeys
        ? [
            ...asBulletArray(changes.bullets),
            ...asBulletArray(changes.items),
            ...(typeof changes.description === "string" ? asBulletArray(changes.description) : []),
          ]
        : []),
    ];
    const seen = new Set(next.map((b) => b.trim().toLowerCase()));
    for (const item of additions) {
      const clean = item.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        next.push(clean);
      }
    }
  }

  return { bullets: next, modified: true };
}

function mergeEducationDetails(
  existingDetails: string,
  changes: Record<string, unknown>,
  operation: SupportedOperation,
  targetMatched: boolean
): { details: string; modified: boolean } {
  const additionList = [
    ...asBulletArray(changes.addDetails),
    ...asBulletArray(changes.addBullets),
    ...asBulletArray(changes.appendBullets),
    ...asBulletArray(changes.newBullet),
    ...(operation === "add" && targetMatched
      ? [...asBulletArray(changes.bullets), ...(typeof changes.details === "string" ? asBulletArray(changes.details) : [])]
      : []),
  ];
  if (additionList.length > 0) {
    const baseParts = existingDetails
      ? existingDetails.split(/\r?\n|\s*·\s*/).map((s) => s.trim()).filter(Boolean)
      : [];
    const seen = new Set(baseParts.map((s) => s.toLowerCase()));
    for (const add of additionList) {
      const key = add.trim().toLowerCase();
      if (key && !seen.has(key)) {
        seen.add(key);
        baseParts.push(add.trim());
      }
    }
    return { details: baseParts.join(" · "), modified: true };
  }
  if (typeof changes.details === "string") {
    return { details: changes.details.trim(), modified: true };
  }
  if (changes.bullets !== undefined && (operation === "update" || operation === "replace")) {
    return { details: asBulletArray(changes.bullets).join(" · "), modified: true };
  }
  return { details: existingDetails, modified: false };
}

interface TargetCandidate {
  id: string;
  jobTitle?: unknown;
  company?: unknown;
  title?: unknown;
  name?: unknown;
  institution?: unknown;
  degree?: unknown;
  issuer?: unknown;
}

function getItemMatchLabels(item: TargetCandidate): string[] {
  const fields = [item.title, item.name, item.jobTitle, item.company, item.institution, item.degree, item.issuer]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean);
  const combined: string[] = [...fields];
  if (typeof item.jobTitle === "string" && typeof item.company === "string") {
    const jt = item.jobTitle.trim();
    const co = item.company.trim();
    if (jt && co) {
      combined.unshift(`${jt} at ${co}`, `${jt} - ${co}`, `${co} ${jt}`);
    }
  }
  if (typeof item.degree === "string" && typeof item.institution === "string") {
    const deg = item.degree.trim();
    const inst = item.institution.trim();
    if (deg && inst) {
      combined.unshift(`${deg} at ${inst}`, `${deg} - ${inst}`);
    }
  }
  return combined.map((s) => s.toLowerCase().replace(/\s+/g, " ").trim());
}

function resolveTargetItem<T extends TargetCandidate>(
  list: T[],
  targetId: string | null | undefined,
  prefix: string,
  options?: { changes?: Record<string, unknown>; fallbackFirst?: boolean }
): T | undefined {
  const fallbackFirst = options?.fallbackFirst ?? true;
  const trimmed = typeof targetId === "string" ? targetId.trim() : "";

  if (trimmed) {
    const byUuid = list.find((item) => item.id === trimmed);
    if (byUuid) return byUuid;

    const match = trimmed.match(new RegExp(`^(?:${prefix}[_-]?)?#?(\\d+)$`, "i"));
    if (match) {
      const idx = Number(match[1]) - 1;
      if (idx >= 0 && idx < list.length) return list[idx];
    }

    const needle = trimmed.toLowerCase().replace(/\s+/g, " ").trim();
    const exactMatch = list.find((item) => getItemMatchLabels(item).some((lbl) => lbl === needle));
    if (exactMatch) return exactMatch;
    if (needle.length >= 2) {
      const fuzzyMatch = list.find((item) =>
        getItemMatchLabels(item).some((lbl) => lbl.includes(needle) || needle.includes(lbl))
      );
      if (fuzzyMatch) return fuzzyMatch;
    }
  }

  const changes = options?.changes;
  if (changes) {
    const hints = [
      changes.title,
      changes.name,
      changes.jobTitle && changes.company ? `${changes.jobTitle} at ${changes.company}` : undefined,
      changes.company,
      changes.jobTitle,
      changes.institution,
      changes.degree,
    ]
      .map((v) => (typeof v === "string" ? v.trim().toLowerCase().replace(/\s+/g, " ") : ""))
      .filter((s) => s.length >= 2);

    for (const hint of hints) {
      const exact = list.find((item) => getItemMatchLabels(item).some((lbl) => lbl === hint));
      if (exact) return exact;
    }
    for (const hint of hints) {
      const fuzzy = list.find((item) =>
        getItemMatchLabels(item).some((lbl) => lbl.includes(hint) || hint.includes(lbl))
      );
      if (fuzzy) return fuzzy;
    }
  }

  if (!trimmed && fallbackFirst) {
    return list[0];
  }
  return undefined;
}

const VALID_SECTION_ORDER_IDS = new Set([
  "personal",
  "summary",
  "experience",
  "internships",
  "education",
  "projects",
  "skills",
  "certifications",
  "achievements",
  "languages",
  "interests",
  "references",
  "publications",
  "volunteer",
  "leadership",
]);

function resolveSectionOrderTokens(
  rawInput: unknown,
  existingOrder: string[],
  customSections: Array<{ id?: unknown; title?: unknown }>
): string[] {
  const tokens = Array.isArray(rawInput)
    ? rawInput.map((v) => String(v).trim()).filter(Boolean)
    : [];
  const customByTitle = new Map<string, string>();
  const customIds = new Set<string>();
  for (const cs of customSections) {
    const id = typeof cs?.id === "string" ? cs.id.trim() : "";
    const title = typeof cs?.title === "string" ? cs.title.trim().toLowerCase() : "";
    if (id) customIds.add(id);
    if (id && title) customByTitle.set(title, id);
  }

  const resolved: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    resolved.push(id);
  };

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (customIds.has(token)) {
      pushUnique(token);
      continue;
    }
    if (customByTitle.has(lower)) {
      pushUnique(customByTitle.get(lower)!);
      continue;
    }
    if (VALID_SECTION_ORDER_IDS.has(lower)) {
      pushUnique(lower);
      continue;
    }
    const normalized = normalizeSectionName(token);
    if (normalized && VALID_SECTION_ORDER_IDS.has(normalized)) {
      pushUnique(normalized);
      continue;
    }
    if (existingOrder.includes(token)) {
      pushUnique(token);
    }
  }

  if (existingOrder.includes("personal") && !seen.has("personal")) {
    resolved.unshift("personal");
    seen.add("personal");
  }
  for (const existing of existingOrder) {
    pushUnique(existing);
  }
  return resolved;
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
      return builder.experience.filter((e) => !isInternshipEntry(e));
    case "internships":
      return builder.experience.filter((e) => isInternshipEntry(e));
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
    case "sectionOrder":
      return builder.sectionOrder;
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
  if (section === "sectionOrder") {
    if (typeof changes.hideSection === "string" || typeof changes.showSection === "string") {
      const { nextHidden } = computeSectionOrderAndHiddenUpdate(
        builder.sectionOrder,
        builder.hiddenSections,
        changes,
        builder.customSections
      );
      return { existingContent: builder.hiddenSections, proposedContent: nextHidden };
    }
    const { nextOrder } = computeSectionOrderAndHiddenUpdate(
      builder.sectionOrder,
      builder.hiddenSections,
      changes,
      builder.customSections
    );
    return { existingContent: builder.sectionOrder, proposedContent: nextOrder };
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
      if (isWholeSectionRemoval(operation, targetId, changes)) {
        return { existingContent: currentFlat, proposedContent: [] };
      }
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
    const prefix = section === "internships" ? "intern" : "exp";
    const target = resolveTargetItem(list, targetId, prefix, {
      changes,
      fallbackFirst: operation !== "add" || hasSubContentAppendKeys(changes),
    });
    const isAddingSubContent =
      operation === "add" && Boolean(target) && (Boolean(targetId) || hasSubContentAppendKeys(changes));

    if (operation === "add" && !isAddingSubContent) {
      const bullets = asBulletArray(
        changes.bullets ?? changes.addBullets ?? changes.appendBullets ?? changes.newBullet ?? changes.description
      );
      return {
        existingContent: list,
        proposedContent: [
          ...list,
          {
            ...changes,
            bullets,
            employmentType:
              typeof changes.employmentType === "string" && changes.employmentType.trim()
                ? changes.employmentType.trim()
                : section === "internships"
                  ? "Internship"
                  : "Full-time",
          },
        ],
      };
    }
    if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
      if (isWholeSectionRemoval(operation, targetId, changes)) {
        return { existingContent: list, proposedContent: [] };
      }
      return {
        existingContent: target || list,
        proposedContent: target ? list.filter((i) => i.id !== target.id) : list,
      };
    }
    if (target) {
      const merged = mergeBulletsForUpdate(target.bullets || [], changes, operation, true);
      const patched: Record<string, unknown> = { ...target };
      for (const key of ["jobTitle", "company", "location", "startDate", "endDate", "isCurrent", "employmentType", "description"] as const) {
        if (changes[key] !== undefined && !isAddingSubContent) patched[key] = changes[key];
      }
      if (merged.modified) {
        patched.bullets = merged.bullets;
        if (typeof changes.description !== "string" || isAddingSubContent) {
          patched.description = merged.bullets.join("\n");
        }
      }
      return { existingContent: target, proposedContent: patched };
    }
    return { existingContent: list, proposedContent: changes };
  }

  if (section === "projects") {
    const list = builder.projects;
    const target = resolveTargetItem(list, targetId, "proj", {
      changes,
      fallbackFirst: operation !== "add" || hasSubContentAppendKeys(changes),
    });
    const isAddingSubContent =
      operation === "add" && Boolean(target) && (Boolean(targetId) || hasSubContentAppendKeys(changes));

    if (operation === "add" && !isAddingSubContent) {
      const bullets = asBulletArray(
        changes.bullets ?? changes.addBullets ?? changes.appendBullets ?? changes.newBullet ?? changes.description
      );
      return { existingContent: list, proposedContent: [...list, { ...changes, bullets }] };
    }
    if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
      if (isWholeSectionRemoval(operation, targetId, changes)) {
        return { existingContent: list, proposedContent: [] };
      }
      return { existingContent: target || list, proposedContent: target ? list.filter((i) => i.id !== target.id) : list };
    }
    if (target) {
      const merged = mergeBulletsForUpdate(target.bullets || [], changes, operation, true);
      const patched: Record<string, unknown> = { ...target };
      for (const key of ["title", "role", "link", "startDate", "endDate", "isOngoing", "description", "technologies"] as const) {
        if (changes[key] !== undefined && !isAddingSubContent) patched[key] = changes[key];
      }
      if (merged.modified) {
        patched.bullets = merged.bullets;
        if (typeof changes.description !== "string" || isAddingSubContent) {
          patched.description = merged.bullets.join("\n");
        }
      }
      return { existingContent: target, proposedContent: patched };
    }
    return { existingContent: list, proposedContent: changes };
  }

  if (section === "education") {
    const list = builder.education;
    const target = resolveTargetItem(list, targetId, "edu", {
      changes,
      fallbackFirst: operation !== "add" || hasSubContentAppendKeys(changes),
    });
    const isAddingSubContent =
      operation === "add" && Boolean(target) && (Boolean(targetId) || hasSubContentAppendKeys(changes));

    if (operation === "add" && !isAddingSubContent) {
      return { existingContent: list, proposedContent: [...list, changes] };
    }
    if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
      if (isWholeSectionRemoval(operation, targetId, changes)) {
        return { existingContent: list, proposedContent: [] };
      }
      return { existingContent: target || list, proposedContent: target ? list.filter((i) => i.id !== target.id) : list };
    }
    if (target) {
      const mergedDetails = mergeEducationDetails(target.details || "", changes, operation, true);
      const patched: Record<string, unknown> = { ...target };
      for (const key of ["institution", "degree", "fieldOfStudy", "startDate", "endDate", "isCurrent"] as const) {
        if (changes[key] !== undefined && !isAddingSubContent) patched[key] = changes[key];
      }
      if (mergedDetails.modified) {
        patched.details = mergedDetails.details;
      }
      return { existingContent: target, proposedContent: patched };
    }
    return { existingContent: list, proposedContent: changes };
  }

  if (section === "certifications" || section === "achievements" || section === "languages" || section === "references") {
    const list = existingContent as Array<{ id: string }>;
    if (operation === "add") return { existingContent: list, proposedContent: [...list, changes] };
    if (isWholeSectionRemoval(operation, targetId, changes)) {
      return { existingContent: list, proposedContent: [] };
    }
    const prefix = section === "certifications" ? "cert" : section === "achievements" ? "ach" : section === "languages" ? "lang" : "ref";
    const target = resolveTargetItem(list, targetId, prefix, { changes, fallbackFirst: true });
    if (operation === "remove") {
      return { existingContent: target || list, proposedContent: target ? list.filter((i) => i.id !== target.id) : list };
    }
    if (operation === "update") {
      return { existingContent: target || list, proposedContent: target ? { ...target, ...changes } : changes };
    }
    return { existingContent: list, proposedContent: changes };
  }

  if (section === "publications" || section === "volunteer" || section === "leadership" || section === "customSections") {
    const list = builder.customSections;
    const target =
      section === "customSections"
        ? resolveTargetItem(list, targetId || (typeof changes.id === "string" ? changes.id : undefined), "custom", {
            changes,
            fallbackFirst: operation !== "add" || hasSubContentAppendKeys(changes),
          })
        : list.find((c) => c.id === section || c.title.toLowerCase().includes(section));

    if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
      if (section === "customSections") {
        return {
          existingContent: target || list,
          proposedContent: target ? null : list,
        };
      }
      return { existingContent: target || null, proposedContent: null };
    }

    if (target) {
      const merged = mergeBulletsForUpdate(target.items || [], changes, operation, true);
      const isAddToTarget = operation === "add" && (Boolean(targetId) || hasSubContentAppendKeys(changes) || section !== "customSections");
      const updated = {
        ...target,
        ...(typeof changes.title === "string" && changes.title.trim() && !isAddToTarget ? { title: changes.title.trim() } : {}),
        ...(typeof changes.content === "string" && !isAddToTarget ? { content: changes.content } : {}),
        items: merged.bullets,
      };
      return { existingContent: target, proposedContent: updated };
    }

    const newItems = asBulletArray(
      changes.items ?? changes.bullets ?? changes.addItems ?? changes.addBullets ?? changes.appendBullets ?? changes.newBullet
    );
    const defaultTitle =
      section === "publications"
        ? "Publications"
        : section === "volunteer"
          ? "Volunteer Experience"
          : section === "leadership"
            ? "Leadership Experience"
            : String(changes.title || "Custom Section");
    const newEntry = {
      id: section === "customSections" ? String(changes.id || targetId || "custom-new") : section,
      title: defaultTitle,
      content: typeof changes.content === "string" ? changes.content : "",
      items: newItems,
    };
    return {
      existingContent: section === "customSections" ? list : null,
      proposedContent: section === "customSections" ? [...list, newEntry] : newEntry,
    };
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
    let hiddenSections = Array.isArray(resumeRow.hiddenSections)
      ? ([...(resumeRow.hiddenSections as string[])])
      : [];
    const removeKeyFromLayout = (key: string) => {
      const orderIdx = sectionOrder.indexOf(key);
      if (orderIdx >= 0) sectionOrder.splice(orderIdx, 1);
      hiddenSections = hiddenSections.filter((h) => h !== key);
    };
    const ensureKeyInLayout = (key: string) => {
      if (!sectionOrder.includes(key)) sectionOrder.push(key);
      hiddenSections = hiddenSections.filter((h) => h !== key);
    };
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
      if (operation === "remove") {
        removeKeyFromLayout("summary");
      } else {
        if (!sectionOrder.includes("summary")) {
          sectionOrder.splice(sectionOrder[0] === "personal" ? 1 : 0, 0, "summary");
        }
        hiddenSections = hiddenSections.filter((h) => h !== "summary");
      }
    } else if (section === "template") {
      const templateId = String(changes.templateId || "").trim().toLowerCase();
      if (!ALLOWED_TEMPLATE_IDS.includes(templateId as (typeof ALLOWED_TEMPLATE_IDS)[number])) {
        throw new Error(`Unsupported templateId "${templateId}".`);
      }
      await tx.update(resumes).set({ template: templateId, updatedAt: new Date() }).where(eq(resumes.id, resumeId));
    } else if (section === "sectionOrder") {
      const { nextOrder, nextHidden } = computeSectionOrderAndHiddenUpdate(
        sectionOrder,
        hiddenSections,
        changes,
        customList.map((c) => ({ id: c?.id, title: c?.title }))
      );
      sectionOrder.splice(0, sectionOrder.length, ...nextOrder);
      hiddenSections = nextHidden;

      if (typeof changes.addSection === "string" && changes.addSection.trim()) {
        const addedKey = resolveSingleSectionOrderKey(
          changes.addSection,
          customList.map((c) => ({ id: c?.id, title: c?.title }))
        );
        const isBuiltIn = VALID_SECTION_ORDER_IDS.has(addedKey);
        if (isBuiltIn && (addedKey === "publications" || addedKey === "volunteer" || addedKey === "leadership")) {
          const exists = customList.some((c) => c?.id === addedKey || String(c?.title || "").toLowerCase().includes(addedKey));
          if (!exists) {
            customList.push({
              id: addedKey,
              title: addedKey === "publications" ? "Publications" : addedKey === "volunteer" ? "Volunteer Experience" : "Leadership Experience",
              content: "",
              items: [],
            });
          }
        } else if (addedKey === "interests") {
          const exists = customList.some((c) => c?.id === "section-interests");
          if (!exists) customList.push({ id: "section-interests", title: "Interests", content: "", items: [] });
        } else if (!isBuiltIn && !customList.some((c) => String(c?.id || "") === addedKey)) {
          customList.push({ id: addedKey, title: changes.addSection.trim(), content: "", items: [] });
        }
      }

      if (typeof changes.removeSection === "string" && changes.removeSection.trim()) {
        const keyToDelete = resolveSingleSectionOrderKey(
          changes.removeSection,
          customList.map((c) => ({ id: c?.id, title: c?.title }))
        );
        const customIdx = customList.findIndex(
          (c) => String(c?.id || "") === keyToDelete || String(c?.title || "").toLowerCase() === changes.removeSection.toString().trim().toLowerCase()
        );
        if (customIdx >= 0) customList.splice(customIdx, 1);
        if (keyToDelete === "certifications") await tx.delete(certifications).where(eq(certifications.resumeId, resumeId));
        else if (keyToDelete === "achievements") await tx.delete(achievements).where(eq(achievements.resumeId, resumeId));
        else if (keyToDelete === "projects") await tx.delete(projects).where(eq(projects.resumeId, resumeId));
        else if (keyToDelete === "education") await tx.delete(education).where(eq(education.resumeId, resumeId));
        else if (keyToDelete === "skills") await tx.delete(skills).where(eq(skills.resumeId, resumeId));
        else if (keyToDelete === "languages") {
          canonical.languages = [];
          const lIdx = customList.findIndex((c) => c?.id === "custom-sec-languages");
          if (lIdx >= 0) customList.splice(lIdx, 1);
        } else if (keyToDelete === "interests") {
          const iIdx = customList.findIndex((c) => c?.id === "section-interests");
          if (iIdx >= 0) customList.splice(iIdx, 1);
        } else if (keyToDelete === "references") {
          const rIdx = customList.findIndex((c) => c?.id === "section-references");
          if (rIdx >= 0) customList.splice(rIdx, 1);
        } else if (keyToDelete === "summary") {
          await tx.update(resumes).set({ professionalSummary: null, updatedAt: new Date() }).where(eq(resumes.id, resumeId));
        } else if (keyToDelete === "experience" || keyToDelete === "internships") {
          const allExps = await tx.select().from(experiences).where(eq(experiences.resumeId, resumeId));
          const wantIntern = keyToDelete === "internships";
          for (const row of allExps) {
            if (isInternshipEntry(row) === wantIntern) {
              await tx.delete(experiences).where(and(eq(experiences.id, row.id), eq(experiences.resumeId, resumeId)));
            }
          }
        }
      }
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
        ensureKeyInLayout("skills");
      } else if (operation === "remove") {
        if (isWholeSectionRemoval(operation, targetId, changes)) {
          await tx.delete(skills).where(eq(skills.resumeId, resumeId));
          removeKeyFromLayout("skills");
        } else {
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
      const scoped = allExps.filter((e) => (isInternSection ? isInternshipEntry(e) : !isInternshipEntry(e)));
      const prefix = isInternSection ? "intern" : "exp";
      const target = resolveTargetItem(scoped, targetId, prefix, {
        changes,
        fallbackFirst: operation !== "add" || hasSubContentAppendKeys(changes),
      });
      const isAddingSubContent =
        operation === "add" && Boolean(target) && (Boolean(targetId) || hasSubContentAppendKeys(changes));

      if (operation === "add" && !isAddingSubContent) {
        const bullets = asBulletArray(
          changes.bullets ?? changes.addBullets ?? changes.appendBullets ?? changes.newBullet ?? changes.description
        );
        const description =
          typeof changes.description === "string" && changes.description.trim()
            ? changes.description.trim()
            : bullets.join("\n");
        const nextEmpType =
          typeof changes.employmentType === "string" && changes.employmentType.trim()
            ? changes.employmentType.trim()
            : isInternSection
              ? "Internship"
              : "Full-time";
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
          employmentType: nextEmpType,
          displayOrder: allExps.length,
        });
        if (isInternSection && !sectionOrder.includes("internships")) {
          sectionOrder.splice(Math.min(3, sectionOrder.length), 0, "internships");
        }
        if (!isInternSection && !sectionOrder.includes("experience")) {
          sectionOrder.splice(Math.min(2, sectionOrder.length), 0, "experience");
        }
      } else if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
        if (isWholeSectionRemoval(operation, targetId, changes)) {
          for (const row of scoped) {
            await tx.delete(experiences).where(and(eq(experiences.id, row.id), eq(experiences.resumeId, resumeId)));
          }
          removeKeyFromLayout(isInternSection ? "internships" : "experience");
        } else if (target) {
          await tx.delete(experiences).where(and(eq(experiences.id, target.id), eq(experiences.resumeId, resumeId)));
        }
      } else if (target) {
        const merged = mergeBulletsForUpdate(target.bulletPoints || [], changes, operation, true);
        const nextBullets = merged.modified ? merged.bullets : target.bulletPoints || [];
        const nextDesc =
          !isAddingSubContent && typeof changes.description === "string"
            ? changes.description.trim()
            : merged.modified
              ? nextBullets.join("\n")
              : target.description;
        const nextEmpType =
          !isAddingSubContent && typeof changes.employmentType === "string"
            ? changes.employmentType.trim() || null
            : target.employmentType;
        await tx
          .update(experiences)
          .set({
            jobTitle: !isAddingSubContent && typeof changes.jobTitle === "string" ? changes.jobTitle.trim() : target.jobTitle,
            company: !isAddingSubContent && typeof changes.company === "string" ? changes.company.trim() : target.company,
            location: !isAddingSubContent && typeof changes.location === "string" ? changes.location.trim() || null : target.location,
            startDate: !isAddingSubContent && changes.startDate !== undefined ? parseOptionalDate(changes.startDate) : target.startDate,
            endDate:
              !isAddingSubContent && changes.isCurrent === true
                ? null
                : !isAddingSubContent && changes.endDate !== undefined
                  ? parseOptionalDate(changes.endDate)
                  : target.endDate,
            currentlyWorking:
              !isAddingSubContent && changes.isCurrent !== undefined ? Boolean(changes.isCurrent) : target.currentlyWorking,
            employmentType: nextEmpType,
            description: nextDesc ?? null,
            bulletPoints: nextBullets,
            updatedAt: new Date(),
          })
          .where(and(eq(experiences.id, target.id), eq(experiences.resumeId, resumeId)));
      }
    } else if (section === "projects") {
      const rows = await tx
        .select()
        .from(projects)
        .where(eq(projects.resumeId, resumeId))
        .orderBy(asc(projects.displayOrder));
      const target = resolveTargetItem(rows, targetId, "proj", {
        changes,
        fallbackFirst: operation !== "add" || hasSubContentAppendKeys(changes),
      });
      const isAddingSubContent =
        operation === "add" && Boolean(target) && (Boolean(targetId) || hasSubContentAppendKeys(changes));

      if (operation === "add" && !isAddingSubContent) {
        const bullets = asBulletArray(
          changes.bullets ?? changes.addBullets ?? changes.appendBullets ?? changes.newBullet ?? changes.description
        );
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
        if (!sectionOrder.includes("projects")) sectionOrder.push("projects");
        hiddenSections = hiddenSections.filter((h) => h !== "projects");
      } else if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
        if (isWholeSectionRemoval(operation, targetId, changes)) {
          await tx.delete(projects).where(eq(projects.resumeId, resumeId));
          removeKeyFromLayout("projects");
        } else if (target) {
          await tx.delete(projects).where(and(eq(projects.id, target.id), eq(projects.resumeId, resumeId)));
        }
      } else if (target) {
        const merged = mergeBulletsForUpdate(target.bulletPoints || [], changes, operation, true);
        const nextBullets = merged.modified ? merged.bullets : target.bulletPoints || [];
        const techs =
          !isAddingSubContent && changes.technologies !== undefined
            ? Array.isArray(changes.technologies)
              ? changes.technologies.map(String).join(", ")
              : String(changes.technologies)
            : target.technologies;
        await tx
          .update(projects)
          .set({
            name: !isAddingSubContent && typeof changes.title === "string" ? changes.title.trim() : target.name,
            description:
              !isAddingSubContent && typeof changes.description === "string"
                ? changes.description.trim()
                : merged.modified
                  ? nextBullets.join("\n")
                  : target.description,
            technologies: techs,
            bulletPoints: nextBullets,
            projectUrl: !isAddingSubContent && typeof changes.link === "string" ? changes.link.trim() || null : target.projectUrl,
            projectDate: !isAddingSubContent && (changes.endDate !== undefined || changes.startDate !== undefined)
              ? parseOptionalDate(changes.endDate || changes.startDate)
              : target.projectDate,
            updatedAt: new Date(),
          })
          .where(and(eq(projects.id, target.id), eq(projects.resumeId, resumeId)));
      }
    } else if (section === "education") {
      const rows = await tx
        .select()
        .from(education)
        .where(eq(education.resumeId, resumeId))
        .orderBy(asc(education.displayOrder));
      const target = resolveTargetItem(rows, targetId, "edu", {
        changes,
        fallbackFirst: operation !== "add" || hasSubContentAppendKeys(changes),
      });
      const isAddingSubContent =
        operation === "add" && Boolean(target) && (Boolean(targetId) || hasSubContentAppendKeys(changes));

      if (operation === "add" && !isAddingSubContent) {
        const detailText = asBulletArray(
          changes.details ?? changes.addDetails ?? changes.bullets ?? changes.addBullets ?? changes.appendBullets ?? changes.newBullet
        ).join(" · ");
        await tx.insert(education).values({
          resumeId,
          institution: String(changes.institution || "University").trim(),
          degree: String(changes.degree || "Degree").trim(),
          fieldOfStudy: typeof changes.fieldOfStudy === "string" ? changes.fieldOfStudy.trim() || null : null,
          startDate: parseOptionalDate(changes.startDate),
          endDate: parseOptionalDate(changes.endDate),
          honors: detailText || null,
          displayOrder: rows.length,
        });
        ensureKeyInLayout("education");
      } else if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
        if (isWholeSectionRemoval(operation, targetId, changes)) {
          await tx.delete(education).where(eq(education.resumeId, resumeId));
          removeKeyFromLayout("education");
        } else if (target) {
          await tx.delete(education).where(and(eq(education.id, target.id), eq(education.resumeId, resumeId)));
        }
      } else if (target) {
        const baseHonors = target.honors || target.relevantCoursework || "";
        const mergedDetails = mergeEducationDetails(baseHonors, changes, operation, true);
        await tx
          .update(education)
          .set({
            institution: !isAddingSubContent && typeof changes.institution === "string" ? changes.institution.trim() : target.institution,
            degree: !isAddingSubContent && typeof changes.degree === "string" ? changes.degree.trim() : target.degree,
            fieldOfStudy:
              !isAddingSubContent && typeof changes.fieldOfStudy === "string" ? changes.fieldOfStudy.trim() || null : target.fieldOfStudy,
            startDate: !isAddingSubContent && changes.startDate !== undefined ? parseOptionalDate(changes.startDate) : target.startDate,
            endDate: !isAddingSubContent && changes.endDate !== undefined ? parseOptionalDate(changes.endDate) : target.endDate,
            honors: mergedDetails.modified ? mergedDetails.details || null : target.honors,
            updatedAt: new Date(),
          })
          .where(and(eq(education.id, target.id), eq(education.resumeId, resumeId)));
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
        ensureKeyInLayout("certifications");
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
        if (isWholeSectionRemoval(operation, targetId, changes)) {
          await tx.delete(certifications).where(eq(certifications.resumeId, resumeId));
          removeKeyFromLayout("certifications");
        } else {
          const target = resolveTargetItem(rows, targetId, "cert");
          if (target) {
            await tx.delete(certifications).where(and(eq(certifications.id, target.id), eq(certifications.resumeId, resumeId)));
          }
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
        ensureKeyInLayout("achievements");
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
        if (isWholeSectionRemoval(operation, targetId, changes)) {
          await tx.delete(achievements).where(eq(achievements.resumeId, resumeId));
          removeKeyFromLayout("achievements");
        } else {
          const target = resolveTargetItem(rows, targetId, "ach");
          if (target) {
            await tx.delete(achievements).where(and(eq(achievements.id, target.id), eq(achievements.resumeId, resumeId)));
          }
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
        ensureKeyInLayout("languages");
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
        if (isWholeSectionRemoval(operation, targetId, changes)) {
          canonical.languages = [];
          const langCustomIdx = customList.findIndex((c) => c?.id === "custom-sec-languages");
          if (langCustomIdx >= 0) customList.splice(langCustomIdx, 1);
          removeKeyFromLayout("languages");
        } else {
          const filtered = langs.filter((l) => l.id !== targetId && l.language.toLowerCase() !== String(changes.language || "").toLowerCase());
          canonical.languages = filtered;
        }
      }
      if (operation !== "remove") canonical.languages = langs;
    } else if (section === "interests") {
      const idx = customList.findIndex((c) => c?.id === "section-interests");
      if (operation === "remove") {
        if (idx >= 0) customList.splice(idx, 1);
        removeKeyFromLayout("interests");
      } else {
        const content = String(changes.interests ?? "").trim();
        if (idx >= 0) {
          customList[idx] = { id: "section-interests", title: "Interests", content, items: [] };
          ensureKeyInLayout("interests");
        } else if (content) {
          customList.push({ id: "section-interests", title: "Interests", content, items: [] });
          ensureKeyInLayout("interests");
        }
      }
    } else if (section === "references") {
      const idx = customList.findIndex((c) => c?.id === "section-references");
      if (isWholeSectionRemoval(operation, targetId, changes)) {
        if (idx >= 0) customList.splice(idx, 1);
        removeKeyFromLayout("references");
      } else {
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
          ensureKeyInLayout("references");
        } else if (operation === "remove") {
          refs = refs.filter((r) => r.id !== targetId);
        } else if (operation === "update" && refs[0]) {
          const matchIdx = targetId ? refs.findIndex((r) => r.id === targetId) : 0;
          if (matchIdx >= 0) refs[matchIdx] = { ...refs[matchIdx], ...changes };
        }
        const nextEntry = { id: "section-references", title: "References", content: JSON.stringify(refs), items: [] };
        if (idx >= 0) customList[idx] = nextEntry;
        else customList.push(nextEntry);
      }
    } else if (
      section === "publications" ||
      section === "volunteer" ||
      section === "leadership" ||
      section === "customSections"
    ) {
      const defaultTitle =
        section === "publications"
          ? "Publications"
          : section === "volunteer"
            ? "Volunteer Experience"
            : section === "leadership"
              ? "Leadership Experience"
              : String(changes.title || "Custom Section");

      const visibleCustom = customList
        .map((c, rawIdx) => ({ c, rawIdx, id: String(c?.id || ""), title: String(c?.title || "") }))
        .filter(
          (entry) =>
            entry.id !== "section-interests" &&
            entry.id !== "section-references" &&
            entry.id !== "custom-sec-languages" &&
            !/^interests?$/i.test(entry.title) &&
            !/^references?$/i.test(entry.title)
        );

      let matchedRawIdx = -1;
      if (section !== "customSections") {
        matchedRawIdx = customList.findIndex(
          (c) =>
            c?.id === section ||
            (typeof c?.title === "string" && c.title.toLowerCase().includes(section))
        );
      } else {
        const lookupId = targetId || (typeof changes.id === "string" ? changes.id : undefined);
        const allowFallback = operation !== "add" || hasSubContentAppendKeys(changes);
        const matched = resolveTargetItem(visibleCustom, lookupId, "custom", {
          changes,
          fallbackFirst: allowFallback,
        });
        if (matched) matchedRawIdx = matched.rawIdx;
      }

      if (operation === "remove" && !hasSubContentRemoveKeys(changes)) {
        if (matchedRawIdx >= 0) {
          const removedId = String(customList[matchedRawIdx]?.id || "");
          customList.splice(matchedRawIdx, 1);
          if (removedId) {
            removeKeyFromLayout(removedId);
          }
        }
      } else if (matchedRawIdx >= 0) {
        const existingItem = customList[matchedRawIdx];
        const existingId = String(existingItem?.id || (section === "customSections" ? `custom-${Date.now()}` : section));
        const existingItems = Array.isArray(existingItem?.items) ? (existingItem.items as unknown[]).map(String) : [];
        const merged = mergeBulletsForUpdate(existingItems, changes, operation, true);
        const isAddToTarget =
          operation === "add" &&
          (Boolean(targetId) || hasSubContentAppendKeys(changes) || section !== "customSections");
        const updated = {
          id: existingId,
          title:
            !isAddToTarget && typeof changes.title === "string" && changes.title.trim()
              ? changes.title.trim()
              : String(existingItem?.title || defaultTitle),
          content:
            !isAddToTarget && typeof changes.content === "string"
              ? changes.content
              : String(existingItem?.content || ""),
          items: merged.modified ? merged.bullets : existingItems,
        };
        customList[matchedRawIdx] = updated;
        ensureKeyInLayout(existingId);
      } else {
        const secId =
          section === "customSections"
            ? String(changes.id || targetId || `custom-${Date.now()}`)
            : section;
        const nextItems = asBulletArray(
          changes.items ?? changes.bullets ?? changes.addItems ?? changes.addBullets ?? changes.appendBullets ?? changes.newBullet
        );
        customList.push({
          id: secId,
          title: defaultTitle,
          content: typeof changes.content === "string" ? changes.content : "",
          items: nextItems,
        });
        ensureKeyInLayout(secId);
      }
    }

    await tx
      .update(resumes)
      .set({
        customSections: customList,
        sectionOrder,
        hiddenSections,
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
