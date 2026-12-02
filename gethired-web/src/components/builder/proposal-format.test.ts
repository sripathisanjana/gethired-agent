import { describe, expect, it } from "vitest";
import {
  describeProposalChanges,
  formatProposalBoxContent,
  formatProposalPreviewValue,
  formatProposalSectionLabel,
} from "./proposal-format";

describe("formatProposalPreviewValue", () => {
  it("formats every structured resume section in human-readable form without raw JSON", () => {
    const samples: unknown[] = [
      [{ id: "edu-1", institution: "MIT", degree: "M.S.", fieldOfStudy: "Computer Science", startDate: "2022-09", endDate: "2024-05", details: "GPA 3.9" }],
      [{ id: "cert-1", name: "AWS Solutions Architect", issuer: "Amazon", date: "2024-03", link: "https://aws.amazon.com" }],
      [{ id: "lang-1", language: "Spanish", proficiency: "Fluent" }],
      [{ id: "ach-1", title: "Hackathon Winner", date: "2024-01", description: "1st place among 80 teams" }],
      [{ id: "ref-1", name: "Jane Doe", jobTitle: "Engineering Manager", company: "Acme", email: "jane@acme.com", phone: "555-0100" }],
      [{ id: "exp-1", jobTitle: "DevOps Engineer", company: "Google", location: "Mountain View", startDate: "2023-01", endDate: "2024-01", bullets: ["Automated Kubernetes rollouts"] }],
      [{ id: "proj-1", title: "StreamFlow", role: "Lead", technologies: ["Go", "Kafka"], bullets: ["Processed 50k events/sec"] }],
      { fullName: "Alex Rivera", jobTitle: "Junior Software Engineer", email: "alex@example.com" },
      [{ id: "c1", title: "Publications", items: ["Distributed Tracing at Scale (2025)"] }],
      { headingColor: "#1e3a8a", headingFont: "Times New Roman", fontFamily: "Plus Jakarta Sans", primaryColor: "#0284c7", sidebarWidth: 31 },
    ];

    for (const sample of samples) {
      const formatted = formatProposalPreviewValue(sample);
      expect(formatted).not.toContain("{");
      expect(formatted).not.toContain("}");
      expect(formatted).not.toContain("[object Object]");
      expect(formatted.length).toBeGreaterThan(5);
    }

    expect(formatProposalPreviewValue(samples[0])).toContain("M.S. in Computer Science — MIT");
    expect(formatProposalPreviewValue(samples[1])).toContain("AWS Solutions Architect — Amazon");
    expect(formatProposalPreviewValue(samples[2])).toBe("Spanish (Fluent)");
    expect(formatProposalPreviewValue(samples[5])).toContain("DevOps Engineer @ Google");
    expect(formatProposalPreviewValue(samples[7])).toContain("Job Title: Junior Software Engineer");
    expect(formatProposalPreviewValue(samples[9])).toContain("Heading Color: #1e3a8a");
    expect(formatProposalPreviewValue(samples[9])).toContain("Heading Font: Times New Roman");
    expect(formatProposalPreviewValue(samples[9])).not.toContain("sidebarWidth");
  });

  it("extracts exact Before -> After field diffs for skills, theme, template, summary, and removed projects", () => {
    const skillDiffs = describeProposalChanges({
      section: "skills",
      operation: "add",
      existingContent: [{ id: "g1", name: "languages", skills: ["JavaScript"] }],
      proposedContent: [
        { id: "g1", name: "languages", skills: ["JavaScript", "Python"] },
        { id: "g2", name: "devops", skills: ["Docker"] },
      ],
    });
    expect(skillDiffs).toEqual([
      { label: "Added Skills", kind: "added", after: "Python, Docker" },
    ]);

    const themeDiffs = describeProposalChanges({
      section: "theme",
      operation: "update",
      existingContent: { headingColor: "#0284c7", fontFamily: "Plus Jakarta Sans", margin: 0.5 },
      proposedContent: { headingColor: "#1e3a8a", fontFamily: "Plus Jakarta Sans", margin: 0.5 },
    });
    expect(themeDiffs).toEqual([
      { label: "Heading Color", kind: "updated", before: "#0284c7", after: "#1e3a8a" },
    ]);

    const templateDiffs = describeProposalChanges({
      section: "template",
      operation: "update",
      existingContent: { templateId: "modern" },
      proposedContent: { templateId: "jakes-resume" },
    });
    expect(templateDiffs).toEqual([
      { label: "Template", kind: "updated", before: "modern", after: "jakes-resume" },
    ]);

    const projectRemoveDiffs = describeProposalChanges({
      section: "projects",
      operation: "remove",
      existingContent: [
        { id: "p1", title: "Legacy Blog", technologies: ["PHP"] },
        { id: "p2", title: "TaskFlow", technologies: ["React"] },
      ],
      proposedContent: [{ id: "p2", title: "TaskFlow", technologies: ["React"] }],
    });
    expect(projectRemoveDiffs[0]).toMatchObject({
      label: "Removed Project",
      kind: "removed",
    });
    expect(projectRemoveDiffs[0].before).toContain("Legacy Blog");
  });

  it("resolves human-readable section names for custom/built-in diffs and formats Original/Changed content boxes", () => {
    expect(
      formatProposalSectionLabel({
        section: "customSections",
        existingContent: { id: "custom-1", title: "Hackathons", items: ["SIH 2025 Winner"] },
        proposedContent: null,
      })
    ).toBe("Hackathons");

    expect(
      formatProposalSectionLabel({
        section: "customSections",
        existingContent: [{ id: "c1", title: "Volunteer" }],
        proposedContent: [
          { id: "c1", title: "Volunteer" },
          { id: "custom-2", title: "Open Source", items: ["Maintainer"] },
        ],
      })
    ).toBe("Open Source");

    expect(formatProposalSectionLabel({ section: "experience" })).toBe("Work Experience");
    expect(formatProposalSectionLabel({ section: "sectionOrder" })).toBe("Section Order");

    const orderBefore = formatProposalBoxContent(
      {
        section: "sectionOrder",
        operation: "update",
        existingContent: ["personal", "summary", "experience", "projects"],
        proposedContent: ["personal", "summary", "projects", "experience"],
      },
      "before"
    );
    const orderAfter = formatProposalBoxContent(
      {
        section: "sectionOrder",
        operation: "update",
        existingContent: ["personal", "summary", "experience", "projects"],
        proposedContent: ["personal", "summary", "projects", "experience"],
      },
      "after"
    );
    expect(orderBefore).toBe("1. Professional Summary\n2. Work Experience\n3. Projects");
    expect(orderAfter).toBe("1. Professional Summary\n2. Projects\n3. Work Experience");

    const removedSectionAfter = formatProposalBoxContent(
      {
        section: "projects",
        operation: "remove",
        existingContent: [{ id: "p1", title: "StreamFlow" }],
        proposedContent: [],
        explanation: 'Removed the "Projects" section from your resume.',
      },
      "after"
    );
    expect(removedSectionAfter).toBe("— (Section removed)");

    const customRemoveDiff = describeProposalChanges({
      section: "customSections",
      operation: "remove",
      existingContent: { id: "custom-1", title: "Hackathons", items: ["SIH 2025 Winner"] },
      proposedContent: null,
      explanation: 'Removed the "Hackathons" section from the resume.',
    });
    expect(customRemoveDiff[0]).toMatchObject({
      label: "Removed Section (Hackathons)",
      kind: "removed",
    });
  });
});
