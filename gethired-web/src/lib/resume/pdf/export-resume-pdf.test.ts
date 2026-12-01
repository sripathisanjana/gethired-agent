import { describe, expect, it } from "vitest";
import { generateResumePdfBytes } from "./export-resume-pdf";
import type { BuilderResume } from "@/types/resume";

function createSampleBuilderResume(overrides: Partial<BuilderResume> = {}): BuilderResume {
  return {
    id: "res-1",
    atsScore: null,
    experienceLevel: "entry",
    scoreStatus: null,
    title: "Backend Developer Resume",
    templateId: "modern",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sourceType: "built",
    theme: {
      fontFamily: "Plus Jakarta Sans",
      fontSize: 10,
      lineHeight: 1.35,
      primaryColor: "#0284c7",
      sectionSpacing: 11,
      margin: 28,
      sidebarWidth: 31,
    },
    sectionOrder: ["personal", "summary", "experience", "skills", "projects", "education"],
    hiddenSections: [],
    sectionTitles: {},
    customSections: [],
    personal: {
      fullName: "Alex Rivera",
      jobTitle: "Backend Developer",
      email: "alex@example.com",
      phone: "+1 (555) 234-5678",
      location: "San Francisco, CA",
      website: "",
      linkedin: "https://linkedin.com/in/alexrivera",
      github: "https://github.com/alexrivera",
    },
    summary: "Backend Software Engineer specializing in TypeScript, Node.js, Python, and PostgreSQL.",
    experience: [
      {
        id: "exp-1",
        jobTitle: "Software Engineer",
        company: "Acme Cloud Systems",
        location: "Remote",
        startDate: "2024-01",
        endDate: "",
        isCurrent: true,
        employmentType: "Full-time",
        description: "Spearheaded API optimization and distributed task queues.",
        bullets: ["Spearheaded API optimization and reduced p95 latency by 35%."],
      },
    ],
    education: [
      {
        id: "edu-1",
        institution: "State University",
        degree: "B.S.",
        fieldOfStudy: "Computer Science",
        startDate: "2019-09",
        endDate: "2023-05",
        isCurrent: false,
        details: "Dean's List",
      },
    ],
    projects: [
      {
        id: "proj-1",
        title: "TaskFlow Analytics",
        role: "Creator",
        link: "https://github.com/alexrivera/taskflow",
        startDate: "2024-02",
        endDate: "2024-06",
        isOngoing: false,
        description: "Real-time telemetry dashboard",
        bullets: ["Engineered PostgreSQL timeseries aggregation pipeline."],
        technologies: ["TypeScript", "PostgreSQL", "React"],
      },
    ],
    skills: [
      { id: "languages", name: "languages", skills: ["Python", "TypeScript", "SQL"] },
      { id: "backend", name: "backend", skills: ["Node.js", "Express"] },
    ],
    certifications: [],
    languages: [],
    achievements: [],
    interests: "",
    references: [],
    ...overrides,
  };
}

describe("@react-pdf/renderer Resume PDF Engine", () => {
  it("generates valid binary PDF documents across single-column, accent-bar, and two-column templates", async () => {
    const modernBytes = await generateResumePdfBytes(createSampleBuilderResume({ templateId: "modern" }));
    const jakeBytes = await generateResumePdfBytes(createSampleBuilderResume({ templateId: "jakes-resume" }));
    const novoBytes = await generateResumePdfBytes(createSampleBuilderResume({ templateId: "novoresume" }));

    for (const bytes of [modernBytes, jakeBytes, novoBytes]) {
      expect(bytes.byteLength).toBeGreaterThan(1500);
      const header = new TextDecoder().decode(bytes.slice(0, 5));
      expect(header).toBe("%PDF-");
    }

    // Distinct layouts must produce distinct PDFs even for identical resume data
    expect(Buffer.from(modernBytes).equals(Buffer.from(novoBytes))).toBe(false);
    expect(Buffer.from(jakeBytes).equals(Buffer.from(novoBytes))).toBe(false);
  });

  it("reflects updated template theme, hidden sections, and custom titles in regenerated PDF", async () => {
    const base = await generateResumePdfBytes(createSampleBuilderResume());
    const modified = await generateResumePdfBytes(
      createSampleBuilderResume({
        hiddenSections: ["projects"],
        sectionTitles: { experience: "Engineering Impact" },
        theme: {
          fontFamily: "Times New Roman",
          headingFont: "Courier",
          fontSize: 10.5,
          lineHeight: 1.4,
          primaryColor: "#0f766e",
          headingColor: "#b91c1c",
          sectionSpacing: 12,
          margin: 30,
        },
      })
    );

    const independentHeadingStyled = await generateResumePdfBytes(
      createSampleBuilderResume({
        theme: {
          fontFamily: "Plus Jakarta Sans",
          headingFont: "Times New Roman",
          fontSize: 10,
          lineHeight: 1.35,
          primaryColor: "#0284c7",
          headingColor: "#1e3a8a",
          nameColor: "#881337",
          sectionSpacing: 11,
          margin: 28,
        },
      })
    );

    expect(modified.byteLength).toBeGreaterThan(1500);
    expect(independentHeadingStyled.byteLength).toBeGreaterThan(1500);
    expect(Buffer.from(base).equals(Buffer.from(modified))).toBe(false);
    expect(Buffer.from(base).equals(Buffer.from(independentHeadingStyled))).toBe(false);
  });
});
