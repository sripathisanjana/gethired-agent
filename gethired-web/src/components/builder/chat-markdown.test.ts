import { describe, expect, it } from "vitest";
import { normalizeTablesToLists, parseMarkdownBlocks, sanitizeBrTags, tokenizeInline } from "./chat-markdown";

describe("chat-markdown parser", () => {
  it("parses headings, lists, rules, and tables cleanly without leaving raw HTML <br> tags", () => {
    const sample = [
      "### Summary & Tips",
      "",
      "| Section | Suggested Tweak |",
      "|---|---|",
      "| **Summary** | First line<br>Second line |",
      "| **Skills** | Add `TypeScript`<br/>Add `SQL` |",
      "",
      "---",
      "",
      "- Keep bullets concise",
      "- Highlight **verified** results",
    ].join("\n");

    const blocks = parseMarkdownBlocks(sample);
    expect(blocks[0]).toEqual({ type: "heading", level: 3, text: "Summary & Tips" });
    expect(blocks[1]).toEqual({
      type: "table",
      headers: ["Section", "Suggested Tweak"],
      rows: [
        ["**Summary**", "First line\nSecond line"],
        ["**Skills**", "Add `TypeScript`\nAdd `SQL`"],
      ],
    });
    expect(blocks[2]).toEqual({ type: "hr" });
    expect(blocks[3]).toEqual({
      type: "ul",
      items: ["Keep bullets concise", "Highlight **verified** results"],
    });
  });

  it("tokenizes bold, italic, inline code, links, and <br> tags cleanly", () => {
    expect(sanitizeBrTags("Line 1<br>Line 2<br />Line 3")).toBe("Line 1\nLine 2\nLine 3");
    const tokens = tokenizeInline("Use **action verbs** with `React` cleanly");
    expect(tokens).toEqual([
      { type: "text", value: "Use " },
      { type: "bold", value: "action verbs" },
      { type: "text", value: " with " },
      { type: "code", value: "React" },
      { type: "text", value: " cleanly" },
    ]);

    const linkTokens = tokenizeInline(
      "Visit [GitHub Profile](https://github.com/torvalds) or https://www.linkedin.com/in/alex-rivera. Avoid [bad](javascript:alert(1))."
    );
    expect(linkTokens).toEqual([
      { type: "text", value: "Visit " },
      { type: "link", label: "GitHub Profile", href: "https://github.com/torvalds" },
      { type: "text", value: " or " },
      {
        type: "link",
        label: "https://www.linkedin.com/in/alex-rivera",
        href: "https://www.linkedin.com/in/alex-rivera",
      },
      { type: "text", value: ". Avoid bad." },
    ]);
  });

  it("converts inline squashed and multi-line job pipe tables into numbered lists", () => {
    const squashed =
      "| Title | Company | City | Link | |---|---|---|----| | Full-Stack Engineer | **Infosys** | Bangalore | [View Job](https://example.com/1) | | Backend Developer | **Zoho** | Chennai | [View Job](https://example.com/2) |";
    const listOut = normalizeTablesToLists(squashed);
    expect(listOut).toContain("1. **Full-Stack Engineer** — **Infosys** · Bangalore · [View Job](https://example.com/1)");
    expect(listOut).toContain("2. **Backend Developer** — **Zoho** · Chennai · [View Job](https://example.com/2)");
    expect(listOut).not.toContain("|---|");
  });
});
