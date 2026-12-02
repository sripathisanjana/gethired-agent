import type { BuilderResume } from "@/types/resume";

export type SuggestionCategory = "Jobs (India)" | "Edit" | "Move" | "ATS" | "Style" | "Profile";

export interface TypingSuggestion {
  id: string;
  text: string;
  category: SuggestionCategory;
  /** "prefix" keeps cursor in the composer so the user can finish typing specifics (e.g. a bullet). */
  mode: "complete" | "prefix";
  keywords: string[];
}

export function getLocalDayKey(isoOrDate?: string | Date): string {
  const d = isoOrDate instanceof Date ? isoOrDate : isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(d.getTime())) {
    const fallback = new Date();
    return `${fallback.getFullYear()}-${String(fallback.getMonth() + 1).padStart(2, "0")}-${String(fallback.getDate()).padStart(2, "0")}`;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatChatDateBadge(isoTimestamp?: string, nowMs = Date.now()): string {
  const target = isoTimestamp ? new Date(isoTimestamp) : new Date(nowMs);
  const safeTarget = Number.isNaN(target.getTime()) ? new Date(nowMs) : target;
  const now = new Date(nowMs);

  const formattedDate = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(safeTarget);

  const targetKey = getLocalDayKey(safeTarget);
  const todayKey = getLocalDayKey(now);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = getLocalDayKey(yesterday);

  if (targetKey === todayKey) {
    return `Today · ${formattedDate}`;
  }
  if (targetKey === yesterdayKey) {
    return `Yesterday · ${formattedDate}`;
  }
  return formattedDate;
}

export function formatMessageTime(isoTimestamp?: string): string {
  if (!isoTimestamp) return "";
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

const PURE_SOCIAL_INPUT_RE = /^(?:h+i+|h+e+y+|h+e+l+o+|hola|namaste|yo|b+y+e+|good\s*bye|thanks?(?:\s+you)?|ok|okay)$/i;

export function getTypingSuggestions(query: string, resume?: BuilderResume): TypingSuggestion[] {
  const trimmed = query.trim();
  if (trimmed.length < 2 || PURE_SOCIAL_INPUT_RE.test(trimmed)) {
    return [];
  }

  const lower = trimmed.toLowerCase();
  const candidates: TypingSuggestion[] = [];
  const push = (item: TypingSuggestion) => {
    if (!candidates.some((c) => c.text.toLowerCase() === item.text.toLowerCase())) {
      candidates.push(item);
    }
  };

  const roleTitle = resume?.personal?.jobTitle?.trim() || "Software Engineer";
  const topProject = resume?.projects?.[0]?.title?.trim();
  const topExp = resume?.experience?.find((e) => !/intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`));
  const topIntern = resume?.experience?.find((e) => /intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`));
  const topEdu = resume?.education?.[0];

  // Dynamic India job search completions
  if (roleTitle) {
    push({
      id: "job-role-hyd",
      text: `Show me ${roleTitle} jobs in Hyderabad`,
      category: "Jobs (India)",
      mode: "complete",
      keywords: ["show", "job", "jobs", "openings", "hyderabad", "india", "find", roleTitle.toLowerCase()],
    });
    push({
      id: "job-role-blr",
      text: `Show me ${roleTitle} jobs in Bengaluru`,
      category: "Jobs (India)",
      mode: "complete",
      keywords: ["show", "job", "jobs", "openings", "bengaluru", "bangalore", "india", roleTitle.toLowerCase()],
    });
    push({
      id: "job-role-anywhere",
      text: `Show me ${roleTitle} jobs anywhere in India`,
      category: "Jobs (India)",
      mode: "complete",
      keywords: ["show", "job", "jobs", "openings", "anywhere", "india", "remote", roleTitle.toLowerCase()],
    });
  }

  push(
    {
      id: "job-python-hyd",
      text: "Show me Python developer jobs in Hyderabad",
      category: "Jobs (India)",
      mode: "complete",
      keywords: ["python", "developer", "jobs", "openings", "hyderabad", "india", "live", "show"],
    },
    {
      id: "job-fullstack-pune",
      text: "Show me Full-Stack developer jobs in Pune",
      category: "Jobs (India)",
      mode: "complete",
      keywords: ["full", "stack", "fullstack", "react", "node", "jobs", "pune", "mumbai", "chennai", "delhi"],
    },
    {
      id: "job-data-mumbai",
      text: "Show me Data Analyst jobs in Mumbai",
      category: "Jobs (India)",
      mode: "complete",
      keywords: ["data", "analyst", "sql", "python", "jobs", "mumbai", "delhi", "noida", "gurugram", "india"],
    },
    {
      id: "job-suggest-resume",
      text: "Suggest suitable roles & live India job openings for my uploaded resume",
      category: "Jobs (India)",
      mode: "complete",
      keywords: ["suggest", "roles", "openings", "uploaded", "resume", "fit", "match", "linkedin", "naukri"],
    }
  );

  // Resume-specific sub-bullet and section move completions
  if (topExp) {
    push({
      id: "bullet-exp",
      text: `Add a bullet point under my ${topExp.jobTitle} role at ${topExp.company}: `,
      category: "Edit",
      mode: "prefix",
      keywords: ["add", "bullet", "sub-bullet", "point", "under", "experience", "work", topExp.company.toLowerCase(), topExp.jobTitle.toLowerCase()],
    });
    push({
      id: "move-exp-to-proj",
      text: `Move ${topExp.jobTitle} from Work Experience to Projects`,
      category: "Move",
      mode: "complete",
      keywords: ["move", "transfer", "experience", "projects", topExp.jobTitle.toLowerCase()],
    });
  }

  if (topIntern) {
    push({
      id: "move-intern-to-exp",
      text: `Move ${topIntern.jobTitle} from Internships to Work Experience`,
      category: "Move",
      mode: "complete",
      keywords: ["move", "internship", "internships", "experience", "work", topIntern.jobTitle.toLowerCase()],
    });
    push({
      id: "bullet-intern",
      text: `Add a bullet point under my ${topIntern.jobTitle} internship: `,
      category: "Edit",
      mode: "prefix",
      keywords: ["add", "bullet", "under", "internship", topIntern.jobTitle.toLowerCase()],
    });
  }

  if (topProject) {
    push({
      id: "bullet-project",
      text: `Add a bullet point under my "${topProject}" project: `,
      category: "Edit",
      mode: "prefix",
      keywords: ["add", "bullet", "point", "under", "project", topProject.toLowerCase()],
    });
    push({
      id: "move-proj-to-exp",
      text: `Move "${topProject}" from Projects to Work Experience`,
      category: "Move",
      mode: "complete",
      keywords: ["move", "transfer", "project", "projects", "experience", topProject.toLowerCase()],
    });
  }

  if (topEdu) {
    push({
      id: "detail-edu",
      text: `Add a detail under my ${topEdu.degree} at ${topEdu.institution}: `,
      category: "Edit",
      mode: "prefix",
      keywords: ["add", "detail", "bullet", "under", "education", "degree", "cgpa", topEdu.institution.toLowerCase()],
    });
  }

  push(
    {
      id: "add-section-certifications",
      text: "Add a Certifications section",
      category: "Edit",
      mode: "complete",
      keywords: ["add", "create", "new", "section", "certifications", "certificate"],
    },
    {
      id: "add-section-hackathons",
      text: "Add a Hackathons section",
      category: "Edit",
      mode: "complete",
      keywords: ["add", "create", "new", "custom", "section", "hackathons", "awards", "publications"],
    },
    {
      id: "remove-section-interests",
      text: "Remove the Interests section",
      category: "Edit",
      mode: "complete",
      keywords: ["remove", "delete", "drop", "erase", "clear", "section", "interests", "certifications", "projects"],
    },
    {
      id: "delete-projects-section",
      text: "Delete the Projects section",
      category: "Edit",
      mode: "complete",
      keywords: ["delete", "remove", "drop", "clear", "projects", "section"],
    },
    {
      id: "swap-projects-experience",
      text: "Swap Projects and Work Experience",
      category: "Move",
      mode: "complete",
      keywords: ["swap", "switch", "interchange", "flip", "rearrange", "reorder", "projects", "experience", "sections"],
    },
    {
      id: "swap-skills-education",
      text: "Swap Skills and Education",
      category: "Move",
      mode: "complete",
      keywords: ["swap", "switch", "interchange", "flip", "rearrange", "skills", "education", "sections"],
    },
    {
      id: "rearrange-sections-list",
      text: "Rearrange sections: Summary, Skills, Projects, Work Experience, Education",
      category: "Move",
      mode: "complete",
      keywords: ["rearrange", "reorder", "order", "organize", "sections", "summary", "skills", "projects", "experience"],
    },
    {
      id: "move-projects-above-exp",
      text: "Move Projects above Work Experience",
      category: "Move",
      mode: "complete",
      keywords: ["move", "reorder", "order", "section", "projects", "above", "before", "up", "experience"],
    },
    {
      id: "move-skills-above-edu",
      text: "Move Skills before Education",
      category: "Move",
      mode: "complete",
      keywords: ["move", "reorder", "order", "section", "skills", "above", "before", "up", "education"],
    },
    {
      id: "ats-basic",
      text: "What is my basic ATS score?",
      category: "ATS",
      mode: "complete",
      keywords: ["ats", "score", "check", "present", "current", "basic", "readiness", "resume"],
    },
    {
      id: "ats-jobs-fit",
      text: "Do you think I will get jobs with this resume?",
      category: "ATS",
      mode: "complete",
      keywords: ["will", "get", "jobs", "shortlisted", "chances", "critique", "review", "ats"],
    },
    {
      id: "edit-ats-friendly",
      text: "Make my resume ATS-friendly",
      category: "ATS",
      mode: "complete",
      keywords: ["make", "ats", "friendly", "optimize", "tailor", "improve", "resume"],
    },
    {
      id: "edit-summary",
      text: "Improve my professional summary",
      category: "Edit",
      mode: "complete",
      keywords: ["improve", "rewrite", "update", "professional", "summary", "profile"],
    },
    {
      id: "edit-experience",
      text: "Improve my work experience descriptions",
      category: "Edit",
      mode: "complete",
      keywords: ["improve", "strengthen", "bullets", "work", "experience", "descriptions"],
    },
    {
      id: "edit-skills",
      text: "Add Python, TypeScript, and PostgreSQL to my skills",
      category: "Edit",
      mode: "complete",
      keywords: ["add", "include", "skills", "python", "typescript", "postgresql", "react", "docker", "java"],
    },
    {
      id: "profile-linkedin",
      text: "Take me to my LinkedIn profile",
      category: "Profile",
      mode: "complete",
      keywords: ["take", "open", "go", "visit", "linkedin", "profile"],
    },
    {
      id: "profile-github",
      text: "Take me to my GitHub profile",
      category: "Profile",
      mode: "complete",
      keywords: ["take", "open", "go", "visit", "github", "profile"],
    },
    {
      id: "style-navy",
      text: "Change heading color to navy",
      category: "Style",
      mode: "complete",
      keywords: ["change", "color", "colour", "heading", "navy", "blue", "theme"],
    },
    {
      id: "style-font",
      text: "Change font to Times New Roman",
      category: "Style",
      mode: "complete",
      keywords: ["change", "font", "typography", "times", "serif", "clean", "sans"],
    }
  );

  const tokens = lower.split(/\s+/).filter(Boolean);
  const scored = candidates
    .map((item) => {
      const textLower = item.text.toLowerCase();
      if (textLower === lower) return { item, score: -1 }; // Already typed verbatim

      let score = 0;
      if (textLower.startsWith(lower)) score += 100;
      else if (textLower.includes(lower)) score += 60;

      let matchedTokens = 0;
      for (const tok of tokens) {
        if (tok.length < 2 && tokens.length > 1) continue;
        if (textLower.includes(tok)) {
          matchedTokens += 1;
          score += 20;
        } else if (item.keywords.some((kw) => kw.startsWith(tok) || kw.includes(tok))) {
          matchedTokens += 1;
          score += 12;
        }
      }

      if (matchedTokens === 0 && score === 0) return { item, score: 0 };
      if (matchedTokens === tokens.length) score += 25;
      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, 5).map((s) => s.item);
}
