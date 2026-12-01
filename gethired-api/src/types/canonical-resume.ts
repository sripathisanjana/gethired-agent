import { z } from "zod";

export const CanonicalSkillBucketsSchema = z.object({
  languages: z.array(z.string()).default([]),
  frontend: z.array(z.string()).default([]),
  backend: z.array(z.string()).default([]),
  database: z.array(z.string()).default([]),
  cloud: z.array(z.string()).default([]),
  devops: z.array(z.string()).default([]),
  testing: z.array(z.string()).default([]),
  ai: z.array(z.string()).default([]),
  operatingSystems: z.array(z.string()).default([]),
  mobile: z.array(z.string()).default([]),
  tools: z.array(z.string()).default([]),
  softSkills: z.array(z.string()).default([]),
  miscellaneous: z.array(z.string()).default([]),
});

export const CanonicalResumeSchema = z.object({
  parser_metadata: z
    .object({
      parser: z.string().default("builder"),
      version: z.string().default("1.0"),
      extraction_status: z.enum(["complete", "partial", "empty", "suspiciously_short"]).default("complete"),
      source_text_length: z.number().default(0),
      page_count: z.number().default(1),
      warnings: z.array(z.string()).default([]),
    })
    .default({
      parser: "builder",
      version: "1.0",
      extraction_status: "complete",
      source_text_length: 0,
      page_count: 1,
      warnings: [],
    }),
  candidate: z
    .object({
      candidate_type: z.enum(["fresher", "entry_level", "experienced"]).nullable().default(null),
      candidate_type_evidence: z.string().nullable().default(null),
    })
    .default({ candidate_type: null, candidate_type_evidence: null }),
  contact_information: z.record(z.string(), z.any()).default({}),
  professional_summary: z
    .object({
      raw_text: z.string().nullable().optional(),
      target_role: z.string().nullable().optional(),
      technical_skills_mentioned: z.array(z.string()).default([]),
      generic_statements: z.array(z.string()).default([]),
    })
    .default({ technical_skills_mentioned: [], generic_statements: [] }),
  skills: z
    .object({
      categorized: z.record(z.string(), z.array(z.string())).default({}),
      normalized: z.array(z.string()).default([]),
      evidence: z.array(z.any()).default([]),
    })
    .default({ categorized: {}, normalized: [], evidence: [] }),
  education: z.array(z.any()).default([]),
  internship_experience: z.array(z.any()).default([]),
  professional_experience: z.array(z.any()).default([]),
  projects: z.array(z.any()).default([]),
  certifications: z.array(z.any()).default([]),
  achievements: z.array(z.any()).default([]),
  languages: z
    .array(
      z.object({
        id: z.string().optional(),
        language: z.string(),
        proficiency: z.string().optional(),
      })
    )
    .default([]),
  custom_sections: z
    .array(
      z.object({
        id: z.string().optional(),
        title: z.string(),
        section_type: z.enum(["skills", "bullets", "text", "key_value"]).default("bullets"),
        items: z.array(z.string()).default([]),
        content: z.string().nullable().optional(),
      })
    )
    .default([]),
  detected_order: z.array(z.string()).default([]),
});

export type CanonicalResume = z.infer<typeof CanonicalResumeSchema>;

export const SKILL_CATEGORIES = [
  "languages",
  "frontend",
  "backend",
  "database",
  "cloud",
  "devops",
  "testing",
  "ai",
  "operatingSystems",
  "mobile",
  "tools",
  "softSkills",
  "miscellaneous",
] as const;

export function normalizeSkillCategory(raw?: string | null): (typeof SKILL_CATEGORIES)[number] {
  const s = (raw || "").toLowerCase().trim();
  if (s.includes("lang")) return "languages";
  if (s.includes("front") || s === "ui") return "frontend";
  if (s.includes("back") || s.includes("api")) return "backend";
  if (s.includes("data") || s.includes("sql") || s.includes("db")) return "database";
  if (s.includes("cloud")) return "cloud";
  if (s.includes("devops") || s.includes("ci") || s.includes("infra")) return "devops";
  if (s.includes("test") || s.includes("qa")) return "testing";
  if (s === "ai" || s.includes("ml") || s.includes("machine")) return "ai";
  if (s.includes("operating") || s === "os") return "operatingSystems";
  if (s.includes("mobile")) return "mobile";
  if (s.includes("tool") || s.includes("platform")) return "tools";
  if (s.includes("soft") || s.includes("non-tech")) return "softSkills";
  return "miscellaneous";
}

export function inferSkillCategoryFromName(name: string): (typeof SKILL_CATEGORIES)[number] {
  const lower = name.trim().toLowerCase();
  if (["python", "typescript", "javascript", "java", "go", "golang", "rust", "c", "c++", "c#", "sql", "ruby", "php", "swift", "kotlin"].includes(lower)) {
    return "languages";
  }
  if (["react", "next.js", "nextjs", "vue", "angular", "svelte", "tailwind", "tailwindcss", "html", "css"].includes(lower)) {
    return "frontend";
  }
  if (["node.js", "nodejs", "express", "nestjs", "fastapi", "django", "flask", "spring", "graphql", "rest"].includes(lower)) {
    return "backend";
  }
  if (["postgresql", "postgres", "mysql", "mongodb", "redis", "sqlite", "elasticsearch", "dynamodb"].includes(lower)) {
    return "database";
  }
  if (["aws", "gcp", "azure", "cloudflare", "vercel"].includes(lower)) {
    return "cloud";
  }
  if (["docker", "kubernetes", "k8s", "terraform", "github actions", "jenkins", "ci/cd"].includes(lower)) {
    return "devops";
  }
  if (["vitest", "jest", "playwright", "cypress", "pytest"].includes(lower)) {
    return "testing";
  }
  if (["pytorch", "tensorflow", "langchain", "openai", "gemini", "llm", "rag"].includes(lower)) {
    return "ai";
  }
  if (["git", "github", "linux", "postman", "figma", "jira"].includes(lower)) {
    return "tools";
  }
  if (["leadership", "communication", "mentorship", "teamwork", "agile", "scrum"].includes(lower)) {
    return "softSkills";
  }
  return "miscellaneous";
}
