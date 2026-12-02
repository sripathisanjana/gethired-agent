export type InlineToken =
  | { type: "text"; value: string }
  | { type: "bold"; value: string }
  | { type: "italic"; value: string }
  | { type: "code"; value: string }
  | { type: "link"; label: string; href: string };

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "hr" }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "paragraph"; text: string };

export function sanitizeBrTags(text: string): string {
  return text.replace(/<br\s*\/?>/gi, "\n").trim();
}

function formatPipeRowCells(cells: string[]): string {
  const cleaned = cells.map((c) => c.trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  const first = cleaned[0].replace(/^\*\*|\*\*$/g, "");
  const rest = cleaned.slice(1);
  return rest.length > 0 ? `**${first}** — ${rest.join(" · ")}` : cleaned[0];
}

// Converts Markdown pipe tables (including squashed inline tables) into clean vertical numbered lists
export function normalizeTablesToLists(markdown: string): string {
  // Handle single-line squashed pipe tables: `| H1 | H2 | |---|---| | V1 | V2 |`
  const expandedInline = markdown.replace(
    /(\|[^\n|]+(?:\|[^\n|]+)+\|)\s*(\|[\s:-]+(?:\|[\s:-]+)+\|)\s*((?:\|[^\n]+\|(?:\s*\|[^\n]+\|)*))/g,
    (_full, header, _sep, body) => {
      const colCount = String(header)
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|").length;
      const splitRows = String(body)
        .split(/\|\s*\n\s*\||\|\s+\|/)
        .map((r) => r.replace(/^\||\|$/g, "").trim())
        .filter(Boolean);
      const rawRowCells =
        splitRows.length > 1 || splitRows[0]?.split("|").length === colCount
          ? splitRows.map((r) => r.split("|"))
          : (() => {
              const allCells = String(body)
                .replace(/^\||\|$/g, "")
                .split("|")
                .map((c) => c.trim())
                .filter(Boolean);
              const chunks: string[][] = [];
              for (let c = 0; c < allCells.length; c += Math.max(1, colCount)) {
                chunks.push(allCells.slice(c, c + colCount));
              }
              return chunks;
            })();
      const items = rawRowCells
        .map((cells, idx) => {
          const formatted = formatPipeRowCells(cells);
          return formatted ? `${idx + 1}. ${formatted}` : "";
        })
        .filter(Boolean);
      return items.length > 0 ? `\n\n${items.join("\n")}\n\n` : _full;
    }
  );

  // Also convert multi-line Markdown tables cleanly to numbered lists
  const lines = expandedInline.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const next = lines[i + 1] ?? "";
    const isTableStart =
      line.trim().startsWith("|") &&
      line.trim().endsWith("|") &&
      /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(next);

    if (isTableStart) {
      i += 2;
      let itemIndex = 1;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const rawCells = lines[i].trim().replace(/^\||\|$/g, "").split("|");
        const formatted = formatPipeRowCells(rawCells);
        if (formatted) {
          out.push(`${itemIndex}. ${formatted}`);
          itemIndex += 1;
        }
        i += 1;
      }
      out.push("");
      continue;
    }

    out.push(line);
    i += 1;
  }

  return out.join("\n");
}

export function sanitizeSafeHttpUrl(rawHref: string): string | null {
  try {
    const parsed = new URL(rawHref.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function tokenizeInline(text: string): InlineToken[] {
  const clean = sanitizeBrTags(text);
  const tokens: InlineToken[] = [];
  const pushText = (value: string) => {
    if (!value) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === "text") {
      prev.value += value;
    } else {
      tokens.push({ type: "text", value });
    }
  };
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((?:[^()\s]+|\([^()\s]*\))+\)|\bhttps?:\/\/[^\s<>()\]]+|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(clean)) !== null) {
    if (match.index > lastIndex) {
      pushText(clean.slice(lastIndex, match.index));
    }
    const raw = match[0];
    if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push({ type: "bold", value: raw.slice(2, -2) });
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("[") && raw.includes("](") && raw.endsWith(")")) {
      const mdMatch = raw.match(/^\[([^\]]+)\]\(([\s\S]+)\)$/);
      const safeHref = mdMatch ? sanitizeSafeHttpUrl(mdMatch[2]) : null;
      if (mdMatch && safeHref) {
        tokens.push({ type: "link", label: mdMatch[1], href: safeHref });
      } else {
        pushText(mdMatch ? mdMatch[1] : raw);
      }
    } else if (/^https?:\/\//i.test(raw)) {
      const punctMatch = raw.match(/^(.*?)([.,;:!?]+)$/);
      const urlCandidate = punctMatch ? punctMatch[1] : raw;
      const trailingPunct = punctMatch ? punctMatch[2] : "";
      const safeHref = sanitizeSafeHttpUrl(urlCandidate);
      if (safeHref) {
        tokens.push({ type: "link", label: urlCandidate, href: safeHref });
        if (trailingPunct) {
          pushText(trailingPunct);
        }
      } else {
        pushText(raw);
      }
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      tokens.push({ type: "italic", value: raw.slice(1, -1) });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < clean.length) {
    pushText(clean.slice(lastIndex));
  }
  return tokens;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => sanitizeBrTags(cell.trim()));
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Markdown table: header row + separator row + 0+ body rows
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && !/^[-*_]{3,}$/.test(lines[i].trim())) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    // Paragraph (gather consecutive non-empty non-block lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        /^[-*_]{3,}$/.test(t) ||
        /^#{1,4}\s+/.test(t) ||
        /^[-*•]\s+/.test(t) ||
        /^\d+[.)]\s+/.test(t) ||
        (t.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}
