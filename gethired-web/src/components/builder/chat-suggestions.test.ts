import { describe, expect, it } from "vitest";
import type { BuilderResume } from "@/types/resume";
import { formatChatDateBadge, getLocalDayKey, getTypingSuggestions } from "./chat-suggestions";

describe("chat-suggestions and date dividers", () => {
  it("formats Today, Yesterday, and older calendar dates for multi-day conversations", () => {
    const now = new Date("2026-12-02T10:15:00");
    const todayMsg = new Date("2026-12-02T09:00:00").toISOString();
    const yesterdayMsg = new Date("2026-12-01T18:30:00").toISOString();
    const olderMsg = new Date("2026-11-28T14:00:00").toISOString();

    expect(getLocalDayKey(todayMsg)).toBe("2026-12-02");
    expect(getLocalDayKey(yesterdayMsg)).toBe("2026-12-01");
    expect(formatChatDateBadge(todayMsg, now.getTime())).toMatch(/^Today · /);
    expect(formatChatDateBadge(yesterdayMsg, now.getTime())).toMatch(/^Yesterday · /);
    expect(formatChatDateBadge(olderMsg, now.getTime())).not.toMatch(/^(Today|Yesterday)/);
  });

  it("provides personalized India job, move, and sub-bullet suggestions while typing", () => {
    const sampleResume = {
      personal: { jobTitle: "Backend Developer" },
      experience: [
        {
          id: "exp-1",
          jobTitle: "Backend Developer",
          company: "CoreStack",
          employmentType: "Full-time",
        },
        {
          id: "exp-2",
          jobTitle: "Software Intern",
          company: "FinLabs",
          employmentType: "Internship",
        },
      ],
      projects: [{ id: "proj-1", title: "Resume Copilot" }],
      education: [{ id: "edu-1", degree: "B.Tech", institution: "JNTU Hyderabad" }],
    } as unknown as BuilderResume;

    expect(getTypingSuggestions("h", sampleResume)).toEqual([]);
    expect(getTypingSuggestions("hey", sampleResume)).toEqual([]);

    const jobMatches = getTypingSuggestions("job", sampleResume);
    expect(jobMatches.some((s) => /Backend Developer jobs in Hyderabad/i.test(s.text))).toBe(true);
    expect(jobMatches.every((s) => !/\b(USA|New York|San Francisco)\b/i.test(s.text))).toBe(true);

    const bulletMatches = getTypingSuggestions("add bullet", sampleResume);
    expect(bulletMatches.some((s) => s.text.includes("CoreStack") && s.mode === "prefix")).toBe(true);
    expect(bulletMatches.some((s) => s.text.includes("Resume Copilot") && s.mode === "prefix")).toBe(true);

    const moveMatches = getTypingSuggestions("move", sampleResume);
    expect(moveMatches.some((s) => /Projects above Work Experience/i.test(s.text))).toBe(true);
    expect(moveMatches.some((s) => /Internships to Work Experience/i.test(s.text))).toBe(true);

    const swapMatches = getTypingSuggestions("swap", sampleResume);
    expect(swapMatches.some((s) => /Swap Projects and Work Experience/i.test(s.text))).toBe(true);
    expect(swapMatches.some((s) => /Swap Skills and Education/i.test(s.text))).toBe(true);

    const rearrangeMatches = getTypingSuggestions("rearrange", sampleResume);
    expect(rearrangeMatches.some((s) => /Rearrange sections:/i.test(s.text))).toBe(true);

    const addSectionMatches = getTypingSuggestions("add section", sampleResume);
    expect(addSectionMatches.some((s) => /Add a Certifications section/i.test(s.text))).toBe(true);

    const removeSectionMatches = getTypingSuggestions("remove section", sampleResume);
    expect(removeSectionMatches.some((s) => /Remove the Interests section/i.test(s.text))).toBe(true);

    const deleteSectionMatches = getTypingSuggestions("delete projects", sampleResume);
    expect(deleteSectionMatches.some((s) => /Delete the Projects section/i.test(s.text))).toBe(true);
  });
});
