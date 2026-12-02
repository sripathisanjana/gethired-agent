import { DEFAULT_SECTION_TITLES } from "@/types/resume";

const FIELD_LABELS: Record<string, string> = {
  fullName: "Full Name",
  jobTitle: "Job Title",
  professionalTitle: "Job Title",
  email: "Email",
  phone: "Phone",
  location: "Location",
  website: "Website",
  linkedin: "LinkedIn",
  github: "GitHub",
  company: "Company",
  employmentType: "Type",
  startDate: "Start",
  endDate: "End",
  isCurrent: "Current Role",
  institution: "Institution",
  degree: "Degree",
  fieldOfStudy: "Field of Study",
  details: "Details",
  title: "Title",
  role: "Role",
  link: "Link",
  isOngoing: "Ongoing",
  technologies: "Technologies",
  description: "Description",
  bullets: "Highlights",
  name: "Name",
  issuer: "Issuer",
  date: "Date",
  language: "Language",
  proficiency: "Proficiency",
  templateId: "Template",
  primaryColor: "Accent Color",
  headingColor: "Heading Color",
  nameColor: "Name Color",
  textColor: "Text Color",
  fontFamily: "Body Font",
  headingFont: "Heading Font",
  fontSize: "Font Size",
  lineHeight: "Line Height",
  sectionSpacing: "Section Spacing",
  margin: "Page Margin",
  summary: "Summary",
  interests: "Interests",
  sectionOrder: "Section Order",
  addBullets: "Added Bullets",
  appendBullets: "Added Bullets",
  newBullet: "New Bullet",
  removeBullets: "Removed Bullets",
  addItems: "Added Items",
  removeItems: "Removed Items",
  addDetails: "Added Details",
};

function formatSectionOrderList(value: unknown): string {
  if (!Array.isArray(value)) return truncateCompact(formatProposalPreviewValue(value), 120);
  const labels = value
    .map((id) => String(id).trim())
    .filter((id) => id && id !== "personal")
    .map((id) => DEFAULT_SECTION_TITLES[id] || (/^custom[-_]\d+$/i.test(id) ? "Custom Section" : humanizeKey(id)));
  return labels.length > 0 ? labels.join(" → ") : "— (Default)";
}

function extractCustomSectionTitle(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const title = (value as Record<string, unknown>).title;
  return typeof title === "string" && title.trim() ? title.trim() : null;
}

export function formatProposalSectionLabel(proposal: {
  section: string;
  existingContent?: unknown;
  proposedContent?: unknown;
  explanation?: string;
}): string {
  if (proposal.section === "customSections") {
    const existingTitle = extractCustomSectionTitle(proposal.existingContent);
    if (existingTitle) return existingTitle;
    const proposedTitle = extractCustomSectionTitle(proposal.proposedContent);
    if (proposedTitle) return proposedTitle;

    if (Array.isArray(proposal.existingContent) && Array.isArray(proposal.proposedContent)) {
      const prevIds = new Set(
        proposal.existingContent
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
          .map((x) => String(x.id || x.title || ""))
      );
      const added = proposal.proposedContent.find(
        (x): x is Record<string, unknown> =>
          Boolean(x && typeof x === "object") && !prevIds.has(String((x as Record<string, unknown>).id || (x as Record<string, unknown>).title || ""))
      );
      const addedTitle = added && typeof added.title === "string" ? added.title.trim() : "";
      if (addedTitle) return addedTitle;

      const nextIds = new Set(
        proposal.proposedContent
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
          .map((x) => String(x.id || x.title || ""))
      );
      const removed = proposal.existingContent.find(
        (x): x is Record<string, unknown> =>
          Boolean(x && typeof x === "object") && !nextIds.has(String((x as Record<string, unknown>).id || (x as Record<string, unknown>).title || ""))
      );
      const removedTitle = removed && typeof removed.title === "string" ? removed.title.trim() : "";
      if (removedTitle) return removedTitle;

      if (proposal.existingContent.length === 1) {
        const onlyPrev = extractCustomSectionTitle(proposal.existingContent[0]);
        if (onlyPrev) return onlyPrev;
      }
      if (proposal.proposedContent.length === 1) {
        const onlyNext = extractCustomSectionTitle(proposal.proposedContent[0]);
        if (onlyNext) return onlyNext;
      }
    }

    const quotedMatch = proposal.explanation?.match(/["']([^"'\n]{2,60})["']\s+section/i);
    if (quotedMatch?.[1]?.trim()) return quotedMatch[1].trim();
    return "Custom Section";
  }

  if (proposal.section === "template") return "Resume Template";
  if (proposal.section === "sectionOrder") return "Section Order";
  if (proposal.section === "theme") return "Theme Styling";
  return DEFAULT_SECTION_TITLES[proposal.section] || humanizeKey(proposal.section);
}

export function formatProposalBoxContent(
  proposal: {
    section: string;
    operation: string;
    existingContent: unknown;
    proposedContent: unknown;
    explanation?: string;
  },
  side: "before" | "after"
): string {
  const sec = (proposal.section || "").toLowerCase();
  const op = (proposal.operation || "").toLowerCase();
  const rawValue = side === "before" ? proposal.existingContent : proposal.proposedContent;

  if (sec === "sectionorder") {
    const isVisibilityChange = /\b(hid|shown|hidden)\b/i.test(proposal.explanation || "");
    if (isVisibilityChange) {
      const hiddenList = Array.isArray(rawValue) ? rawValue.map((x) => String(x).trim()).filter(Boolean) : [];
      if (hiddenList.length === 0) return "All sections visible";
      const labels = hiddenList.map(
        (id) => DEFAULT_SECTION_TITLES[id] || (/^custom[-_]\d+$/i.test(id) ? "Custom Section" : humanizeKey(id))
      );
      return `Hidden sections:\n${labels.map((l) => `• ${l}`).join("\n")}`;
    }

    const orderArr = Array.isArray(rawValue) ? rawValue : asPlainRecord(rawValue)?.sectionOrder;
    if (Array.isArray(orderArr)) {
      const labels = orderArr
        .map((id) => String(id).trim())
        .filter((id) => id && id !== "personal")
        .map((id) => DEFAULT_SECTION_TITLES[id] || (/^custom[-_]\d+$/i.test(id) ? "Custom Section" : humanizeKey(id)));
      return labels.length > 0 ? labels.map((l, idx) => `${idx + 1}. ${l}`).join("\n") : "— (Default order)";
    }
  }

  const isEmptyAfter =
    rawValue === null ||
    rawValue === undefined ||
    rawValue === "" ||
    (Array.isArray(rawValue) && rawValue.length === 0);

  if (side === "after" && op === "remove" && isEmptyAfter) {
    const isWholeRemoval =
      (sec === "customsections" && !Array.isArray(proposal.existingContent)) ||
      sec === "summary" ||
      sec === "interests" ||
      (Array.isArray(proposal.existingContent) &&
        proposal.existingContent.length > 0 &&
        Array.isArray(proposal.proposedContent) &&
        proposal.proposedContent.length === 0) ||
      /\b(?:removed|deleted)\s+(?:the\s+)?["']?[^"'\n]+["']?\s+section\b|\bwhole\s+section\b/i.test(
        proposal.explanation || ""
      );
    if (isWholeRemoval) {
      return "— (Section removed)";
    }
  }

  return formatProposalPreviewValue(rawValue);
}

function humanizeKey(key: string): string {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  return key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDateSpan(start?: unknown, end?: unknown, isCurrent?: unknown): string {
  const s = typeof start === "string" ? start.trim() : "";
  const e = isCurrent ? "Present" : typeof end === "string" ? end.trim() : "";
  if (s && e) return `${s} – ${e}`;
  return s || e || "";
}

function formatObjectEntry(obj: Record<string, unknown>): string {
  if (typeof obj.templateId === "string") {
    return `Template: ${obj.templateId}`;
  }
  if (typeof obj.summary === "string" && Object.keys(obj).length <= 2) {
    return obj.summary.trim() || "— (Empty)";
  }
  if (obj.name && Array.isArray(obj.skills)) {
    const label = humanizeKey(String(obj.name));
    const items = (obj.skills as unknown[]).map((s) => String(s).trim()).filter(Boolean);
    return items.length ? `${label}: ${items.join(", ")}` : `${label}: — (None)`;
  }

  // Reference entry
  if (obj.name && (obj.email || obj.phone || (obj.company && obj.jobTitle))) {
    const header = `${String(obj.name)}${obj.jobTitle ? ` — ${String(obj.jobTitle)}` : ""}${
      obj.company ? ` @ ${String(obj.company)}` : ""
    }`;
    const contact = [obj.email, obj.phone].map((v) => (v ? String(v).trim() : "")).filter(Boolean).join(" · ");
    return contact ? `${header}\n  ${contact}` : header;
  }

  // Personal Info entry (checked BEFORE Experience so `jobTitle` in Personal Info preserves fullName/email/etc.)
  const looksLikePersonalInfo =
    obj.fullName !== undefined ||
    obj.email !== undefined ||
    obj.phone !== undefined ||
    obj.linkedin !== undefined ||
    obj.github !== undefined ||
    obj.website !== undefined;

  // Experience / Internship entry
  if (!looksLikePersonalInfo && (obj.jobTitle || obj.company)) {
    const header = [obj.jobTitle, obj.company].filter(Boolean).map(String).join(" @ ");
    const span = formatDateSpan(obj.startDate, obj.endDate, obj.isCurrent);
    const meta = [span, obj.location, obj.employmentType].filter(Boolean).map(String).join(" · ");
    const bullets = Array.isArray(obj.bullets) ? (obj.bullets as unknown[]).map(String).filter(Boolean) : [];
    const desc = bullets.length === 0 && typeof obj.description === "string" ? obj.description.trim() : "";
    const parts = [header || "Experience Role"];
    if (meta) parts.push(`  ${meta}`);
    if (bullets.length > 0) parts.push(...bullets.map((b) => `  • ${b}`));
    else if (desc) parts.push(`  ${desc}`);
    return parts.join("\n");
  }

  // Education entry
  if (obj.institution || obj.degree || obj.fieldOfStudy) {
    const deg = [obj.degree, obj.fieldOfStudy].filter(Boolean).map(String).join(" in ");
    const header = [deg, obj.institution].filter(Boolean).map(String).join(" — ");
    const span = formatDateSpan(obj.startDate, obj.endDate, obj.isCurrent);
    const meta = [span, obj.details].filter(Boolean).map(String).join(" · ");
    return meta ? `${header}\n  ${meta}` : header;
  }

  // Certification entry
  if (obj.name && (obj.issuer !== undefined || obj.date !== undefined || obj.link !== undefined)) {
    const line = [obj.name, obj.issuer, obj.date].filter(Boolean).map(String).join(" — ");
    return obj.link ? `${line}\n  ${String(obj.link)}` : line;
  }

  // Language entry
  if (typeof obj.language === "string") {
    return obj.proficiency ? `${obj.language} (${String(obj.proficiency)})` : obj.language;
  }

  // Project / Achievement / Custom Section entry
  if (obj.title) {
    const tech = Array.isArray(obj.technologies)
      ? (obj.technologies as unknown[]).map(String).filter(Boolean).join(", ")
      : typeof obj.technologies === "string"
        ? obj.technologies
        : "";
    const role = obj.role ? ` — ${String(obj.role)}` : "";
    const date = obj.date ? ` (${String(obj.date)})` : formatDateSpan(obj.startDate, obj.endDate, obj.isOngoing);
    const header = `${String(obj.title)}${role}${date && !String(date).startsWith(" (") ? ` (${date})` : date || ""}`;
    const bullets = Array.isArray(obj.bullets)
      ? (obj.bullets as unknown[]).map(String).filter(Boolean)
      : Array.isArray(obj.items)
        ? (obj.items as unknown[]).map(String).filter(Boolean)
        : [];
    const desc = typeof obj.description === "string" && obj.description.trim()
      ? obj.description.trim()
      : typeof obj.content === "string" && obj.content.trim()
        ? obj.content.trim()
        : "";
    const lines = [header];
    if (tech) lines.push(`  Stack: ${tech}`);
    if (bullets.length > 0) lines.push(...bullets.map((b) => `  • ${b}`));
    else if (desc) lines.push(`  ${desc}`);
    if (obj.link) lines.push(`  ${String(obj.link)}`);
    return lines.join("\n");
  }

  // Personal info or arbitrary structured record (never fall back to JSON)
  const lines: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (k === "id" || k === "sidebarWidth" || v === undefined || v === null || v === "") continue;
    const label = humanizeKey(k);
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      if (v.every((x) => typeof x === "string" || typeof x === "number")) {
        lines.push(`${label}: ${v.join(", ")}`);
      } else {
        lines.push(`${label}:\n${formatProposalPreviewValue(v)}`);
      }
    } else if (typeof v === "object") {
      lines.push(`${label}:\n${formatObjectEntry(v as Record<string, unknown>)}`);
    } else if (typeof v === "boolean") {
      lines.push(`${label}: ${v ? "Yes" : "No"}`);
    } else {
      lines.push(`${label}: ${String(v)}`);
    }
  }
  return lines.length > 0 ? lines.join("\n") : "— (No changes)";
}

export function formatProposalPreviewValue(value: unknown): string {
  if (value === null || value === undefined) return "— (Empty)";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return "— (Empty)";
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        const parsed = JSON.parse(trimmed);
        return formatProposalPreviewValue(parsed);
      } catch {
        // Regular text string
      }
    }
    return trimmed;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "— (None)";
    return value
      .map((item) => {
        if (item === null || item === undefined) return "";
        if (typeof item === "string" || typeof item === "number") return `• ${String(item)}`;
        if (typeof item === "object" && !Array.isArray(item)) {
          return formatObjectEntry(item as Record<string, unknown>);
        }
        return formatProposalPreviewValue(item);
      })
      .filter(Boolean)
      .join("\n\n");
  }
  if (typeof value === "object") {
    return formatObjectEntry(value as Record<string, unknown>);
  }
  return String(value);
}

export interface ProposalChangeItem {
  label: string;
  kind: "added" | "updated" | "removed";
  before?: string;
  after?: string;
}

function truncateCompact(text: string, maxLen = 90): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (!oneLine) return "—";
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen - 1)}…` : oneLine;
}

function extractFlatSkillStrings(value: unknown): string[] {
  if (!value) return [];
  if (typeof value === "string") {
    return value.split(/,|\n/).map((s) => s.trim()).filter(Boolean);
  }
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) {
      if (typeof item === "string") {
        out.push(item.trim());
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        if (Array.isArray(rec.skills)) {
          for (const sk of rec.skills) {
            if (typeof sk === "string" && sk.trim()) out.push(sk.trim());
          }
        } else if (typeof rec.name === "string" && rec.name.trim()) {
          out.push(rec.name.trim());
        }
      }
    }
    return out.filter(Boolean);
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (Array.isArray(rec.skills)) {
      return rec.skills.map((s) => String(s).trim()).filter(Boolean);
    }
  }
  return [];
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function formatScalarDiffValue(val: unknown): string {
  if (val === null || val === undefined || val === "") return "— (Empty)";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (typeof val === "number" || typeof val === "string") return String(val);
  return truncateCompact(formatProposalPreviewValue(val), 80);
}

export function describeProposalChanges(proposal: {
  section: string;
  operation: string;
  existingContent: unknown;
  proposedContent: unknown;
  explanation?: string;
}): ProposalChangeItem[] {
  const sec = (proposal.section || "").toLowerCase();
  const op = (proposal.operation || "").toLowerCase();

  if (sec === "template") {
    const prevRec = asPlainRecord(proposal.existingContent);
    const nextRec = asPlainRecord(proposal.proposedContent);
    const prevTpl =
      typeof prevRec?.templateId === "string"
        ? prevRec.templateId
        : formatProposalPreviewValue(proposal.existingContent).replace(/^Template:\s*/i, "");
    const nextTpl =
      typeof nextRec?.templateId === "string"
        ? nextRec.templateId
        : formatProposalPreviewValue(proposal.proposedContent).replace(/^Template:\s*/i, "");
    if (prevTpl !== nextTpl) {
      return [{ label: "Template", kind: "updated", before: prevTpl, after: nextTpl }];
    }
  }

  if (sec === "sectionorder") {
    const nextArr = Array.isArray(proposal.proposedContent)
      ? proposal.proposedContent
      : asPlainRecord(proposal.proposedContent)?.sectionOrder;
    return [
      {
        label: "Section Order",
        kind: "updated",
        before: formatSectionOrderList(proposal.existingContent),
        after: formatSectionOrderList(nextArr),
      },
    ];
  }

  if (sec === "skills") {
    const prevSkills = extractFlatSkillStrings(proposal.existingContent);
    const nextSkills = extractFlatSkillStrings(proposal.proposedContent);
    const prevSet = new Set(prevSkills.map((s) => s.toLowerCase()));
    const nextSet = new Set(nextSkills.map((s) => s.toLowerCase()));
    const added = nextSkills.filter((s) => !prevSet.has(s.toLowerCase()));
    const removed = prevSkills.filter((s) => !nextSet.has(s.toLowerCase()));
    const items: ProposalChangeItem[] = [];
    if (added.length > 0) {
      items.push({ label: "Added Skills", kind: "added", after: added.join(", ") });
    }
    if (removed.length > 0) {
      items.push({ label: "Removed Skills", kind: "removed", before: removed.join(", ") });
    }
    if (items.length > 0) return items;
  }

  if (sec === "theme" || sec === "personal") {
    const prevRec = asPlainRecord(proposal.existingContent);
    const nextRec = asPlainRecord(proposal.proposedContent);
    if (prevRec && nextRec) {
      const diffs: ProposalChangeItem[] = [];
      const keys = new Set([...Object.keys(prevRec), ...Object.keys(nextRec)]);
      for (const k of keys) {
        if (k === "id" || k === "sidebarWidth") continue;
        const beforeVal = prevRec[k];
        const afterVal = nextRec[k];
        if (JSON.stringify(beforeVal) === JSON.stringify(afterVal)) continue;
        if (afterVal === undefined && beforeVal === undefined) continue;
        diffs.push({
          label: humanizeKey(k),
          kind: beforeVal === undefined || beforeVal === "" ? "added" : "updated",
          before: beforeVal !== undefined && beforeVal !== "" ? formatScalarDiffValue(beforeVal) : undefined,
          after: formatScalarDiffValue(afterVal),
        });
      }
      if (diffs.length > 0) return diffs;
    }
  }

  if (sec === "summary" || sec === "interests") {
    const before = truncateCompact(formatProposalPreviewValue(proposal.existingContent), 100);
    const after = truncateCompact(formatProposalPreviewValue(proposal.proposedContent), 100);
    return [
      {
        label: humanizeKey(sec),
        kind: op === "remove" ? "removed" : op === "add" ? "added" : "updated",
        before: before !== "— (Empty)" ? before : undefined,
        after: after !== "— (Empty)" ? after : undefined,
      },
    ];
  }

  // Whole-section removal (e.g. removing Certifications, Projects, Interests, or a custom section)
  if (
    op === "remove" &&
    (proposal.proposedContent === null ||
      (Array.isArray(proposal.proposedContent) &&
        proposal.proposedContent.length === 0 &&
        Array.isArray(proposal.existingContent)))
  ) {
    const count = Array.isArray(proposal.existingContent) ? proposal.existingContent.length : 1;
    const prevSummary =
      proposal.existingContent && !Array.isArray(proposal.existingContent)
        ? truncateCompact(formatProposalPreviewValue(proposal.existingContent), 100)
        : `${humanizeKey(sec)} (${count} ${count === 1 ? "entry" : "entries"})`;
    return [
      {
        label: "Removed Section",
        kind: "removed",
        before: prevSummary,
      },
    ];
  }

  // List-based sections (experience, projects, education, certifications, etc.)
  if (Array.isArray(proposal.existingContent) && Array.isArray(proposal.proposedContent)) {
    const prevItems = proposal.existingContent;
    const nextItems = proposal.proposedContent;
    const serializeItem = (x: unknown) => JSON.stringify(x);
    const prevIds = new Set(
      prevItems.map((x) => (x && typeof x === "object" && "id" in x ? String((x as any).id) : serializeItem(x)))
    );
    const nextIds = new Set(
      nextItems.map((x) => (x && typeof x === "object" && "id" in x ? String((x as any).id) : serializeItem(x)))
    );

    const added = nextItems.filter((x) => {
      const key = x && typeof x === "object" && "id" in x ? String((x as any).id) : serializeItem(x);
      return !prevIds.has(key);
    });
    const removed = prevItems.filter((x) => {
      const key = x && typeof x === "object" && "id" in x ? String((x as any).id) : serializeItem(x);
      return !nextIds.has(key);
    });
    const changedPairs: ProposalChangeItem[] = [];
    for (const nextItem of nextItems) {
      if (!nextItem || typeof nextItem !== "object" || !("id" in nextItem)) continue;
      const prevMatch = prevItems.find(
        (p) => p && typeof p === "object" && "id" in p && String((p as any).id) === String((nextItem as any).id)
      );
      if (prevMatch && serializeItem(prevMatch) !== serializeItem(nextItem)) {
        const title =
          (nextItem as any).jobTitle ||
          (nextItem as any).title ||
          (nextItem as any).degree ||
          (nextItem as any).name ||
          humanizeKey(sec);
        changedPairs.push({
          label: String(title),
          kind: "updated",
          before: truncateCompact(formatProposalPreviewValue(prevMatch), 90),
          after: truncateCompact(formatProposalPreviewValue(nextItem), 90),
        });
      }
    }

    const items: ProposalChangeItem[] = [...changedPairs];
    for (const a of added) {
      items.push({
        label: `New ${humanizeKey(sec).replace(/s$/, "")}`,
        kind: "added",
        after: truncateCompact(formatProposalPreviewValue(a), 100),
      });
    }
    for (const r of removed) {
      items.push({
        label: `Removed ${humanizeKey(sec).replace(/s$/, "")}`,
        kind: "removed",
        before: truncateCompact(formatProposalPreviewValue(r), 100),
      });
    }
    if (items.length > 0) return items;
  }

  // Single-item updates (e.g. adding/removing bullets or details under one role/project/custom section)
  const prevObj = asPlainRecord(proposal.existingContent);
  const nextObj = asPlainRecord(proposal.proposedContent);
  if (prevObj && nextObj) {
    const diffs: ProposalChangeItem[] = [];
    const prevList = Array.isArray(prevObj.bullets)
      ? prevObj.bullets.map(String)
      : Array.isArray(prevObj.items)
        ? prevObj.items.map(String)
        : null;
    const nextList = Array.isArray(nextObj.bullets)
      ? nextObj.bullets.map(String)
      : Array.isArray(nextObj.items)
        ? nextObj.items.map(String)
        : null;

    if (prevList && nextList) {
      const prevSet = new Set(prevList.map((b) => b.trim().toLowerCase()));
      const nextSet = new Set(nextList.map((b) => b.trim().toLowerCase()));
      for (const b of nextList) {
        if (!prevSet.has(b.trim().toLowerCase())) {
          diffs.push({ label: "Added Bullet", kind: "added", after: truncateCompact(b, 110) });
        }
      }
      for (const b of prevList) {
        if (!nextSet.has(b.trim().toLowerCase())) {
          diffs.push({ label: "Removed Bullet", kind: "removed", before: truncateCompact(b, 110) });
        }
      }
    }

    for (const k of new Set([...Object.keys(prevObj), ...Object.keys(nextObj)])) {
      if (k === "id" || k === "bullets" || k === "items" || k === "description") continue;
      if (JSON.stringify(prevObj[k]) === JSON.stringify(nextObj[k])) continue;
      if (prevObj[k] === undefined && nextObj[k] === undefined) continue;
      diffs.push({
        label: humanizeKey(k),
        kind: prevObj[k] === undefined || prevObj[k] === "" ? "added" : "updated",
        before: prevObj[k] !== undefined && prevObj[k] !== "" ? formatScalarDiffValue(prevObj[k]) : undefined,
        after: formatScalarDiffValue(nextObj[k]),
      });
    }
    if (diffs.length > 0) return diffs;
  }

  const secLabel = formatProposalSectionLabel(proposal);

  if (op === "remove" && prevObj && !nextObj) {
    return [
      {
        label: `Removed Section (${secLabel})`,
        kind: "removed",
        before: truncateCompact(formatProposalPreviewValue(prevObj), 110),
      },
    ];
  }

  return [
    {
      label: secLabel,
      kind: op === "remove" ? "removed" : op === "add" ? "added" : "updated",
      ...(op === "remove"
        ? {
            before: truncateCompact(
              typeof proposal.existingContent === "string"
                ? proposal.existingContent
                : formatProposalPreviewValue(proposal.existingContent) || proposal.explanation || "",
              110
            ),
          }
        : {
            after: truncateCompact(
              proposal.explanation?.trim() || formatProposalPreviewValue(proposal.proposedContent),
              110
            ),
          }),
    },
  ];
}
