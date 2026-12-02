import { env } from "@/config/env";
import type { BuilderResumePayload } from "@/services/resume-snapshot";
import { getResumeTool, resolveAtsExperienceLevel, type ExperienceLevel } from "./ai-assistant.tool-executor";
import {
  INDIA_LOCATION_PATTERN,
  isJobLocationInIndia,
  isJobPostingLive,
  validateIndiaRequestedLocation,
} from "@/modules/jobs/job-search.service";

export interface JobPortalSearchLink {
  portal: "linkedin" | "indeed" | "naukri" | "glassdoor" | "foundit" | "wellfound" | "internshala";
  label: string;
  url: string;
}

export interface RoleSuggestion {
  roleTitle: string;
  searchQuery: string;
  matchScore: number;
  matchedSkills: string[];
  skillsToStrengthen: string[];
  reason: string;
  portalLinks: JobPortalSearchLink[];
}

export interface LiveJobOpening {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  employmentType: string;
  salary?: string;
  postedAt?: string;
  url: string;
  source: "Remotive" | "Himalayas" | "Arbeitnow" | "Jobicy";
  matchedRole: string;
  matchedSkills: string[];
}

export interface JobOpeningsSuggestionResult {
  resumeSource: "uploaded" | "built";
  uploadedFileName?: string;
  experienceLevel: ExperienceLevel;
  detectedLocation: string;
  workMode: "any" | "remote" | "onsite" | "hybrid";
  detectedSkills: string[];
  suggestedRoles: RoleSuggestion[];
  liveOpenings: LiveJobOpening[];
  portalSearchLinks: JobPortalSearchLink[];
  liveFeedStatus: "live" | "offline_or_empty";
  disclaimer: string;
}

export const KNOWN_RESUME_SKILLS = [
  "TypeScript", "JavaScript", "Python", "Java", "Go", "Rust", "C++", "C#", ".NET", "PHP", "Laravel", "Ruby", "Rails",
  "Kotlin", "Swift", "Dart", "Flutter", "React Native", "Android", "iOS",
  "React", "Next.js", "Vue", "Angular", "Svelte", "HTML", "CSS", "Tailwind CSS", "Redux",
  "Node.js", "Express", "NestJS", "FastAPI", "Django", "Flask", "Spring Boot", "GraphQL", "REST", "REST API", "Microservices",
  "PostgreSQL", "MySQL", "SQLite", "MongoDB", "Redis", "SQL", "NoSQL", "Prisma", "Drizzle", "Elasticsearch",
  "AWS", "Azure", "GCP", "Docker", "Kubernetes", "Terraform", "Ansible", "Linux", "CI/CD", "GitHub Actions", "Jenkins", "Git", "Prometheus", "Grafana",
  "Pandas", "NumPy", "Scikit-learn", "PyTorch", "TensorFlow", "Machine Learning", "Deep Learning", "NLP", "LLM", "LangChain", "RAG", "OpenAI",
  "Power BI", "Tableau", "Excel", "Looker", "Apache Spark", "Airflow", "dbt", "Snowflake", "BigQuery", "ETL",
  "Selenium", "Playwright", "Cypress", "Vitest", "Jest", "JUnit", "PyTest", "Postman", "QA", "Automation Testing",
  "OWASP", "SIEM", "Penetration Testing", "Network Security", "SOC", "IAM",
  "Figma", "Adobe XD", "Sketch", "Wireframing", "Prototyping", "UI Design", "UX Research",
  "Product Management", "Agile", "Scrum", "Jira", "A/B Testing",
  "SEO", "Google Analytics", "Content Marketing", "Performance Marketing", "CRM", "Salesforce",
  "Financial Modeling", "Accounting", "Tally", "System Design", "Distributed Systems", "Kafka", "RabbitMQ",
] as const;

interface RoleProfileDefinition {
  id: string;
  baseTitle: string;
  searchQuery: string;
  fresherTitle?: string;
  seniorTitle?: string;
  titleKeywords: string[];
  coreSkills: string[];
  bonusSkills: string[];
  remotiveTag?: string;
  summaryHint: string;
}

const ROLE_DEFINITIONS: RoleProfileDefinition[] = [
  {
    id: "fullstack",
    baseTitle: "Full-Stack Software Engineer",
    fresherTitle: "Junior Full-Stack Developer / SWE Intern",
    seniorTitle: "Senior Full-Stack Engineer",
    searchQuery: "Full Stack Developer",
    titleKeywords: ["full stack", "full-stack", "fullstack", "software engineer", "software developer", "web developer"],
    coreSkills: ["TypeScript", "JavaScript", "React", "Next.js", "Node.js", "Express", "PostgreSQL", "MySQL", "MongoDB", "SQL"],
    bonusSkills: ["Docker", "AWS", "REST API", "GraphQL", "Tailwind CSS", "Git", "CI/CD", "Redis"],
    remotiveTag: "software-dev",
    summaryHint: "builds end-to-end web applications across frontend UI and backend APIs/databases",
  },
  {
    id: "backend",
    baseTitle: "Backend Developer",
    fresherTitle: "Junior Backend Developer",
    seniorTitle: "Senior Backend Engineer",
    searchQuery: "Backend Developer",
    titleKeywords: ["backend", "back-end", "api developer", "server engineer", "platform developer"],
    coreSkills: ["Node.js", "Python", "Java", "Go", "Express", "FastAPI", "Django", "Spring Boot", "PostgreSQL", "MySQL", "MongoDB", "SQL", "REST API"],
    bonusSkills: ["TypeScript", "Docker", "Kubernetes", "Redis", "Microservices", "Kafka", "System Design", "AWS", "GraphQL"],
    remotiveTag: "software-dev",
    summaryHint: "designs scalable APIs, services, and database architectures",
  },
  {
    id: "frontend",
    baseTitle: "Frontend Developer",
    fresherTitle: "Junior Frontend Developer",
    seniorTitle: "Senior Frontend Engineer",
    searchQuery: "Frontend Developer",
    titleKeywords: ["frontend", "front-end", "ui developer", "react developer", "next.js developer"],
    coreSkills: ["React", "Next.js", "TypeScript", "JavaScript", "HTML", "CSS", "Tailwind CSS", "Vue", "Angular"],
    bonusSkills: ["Redux", "GraphQL", "Playwright", "Jest", "Vitest", "Figma", "REST API"],
    remotiveTag: "software-dev",
    summaryHint: "crafts responsive, accessible web interfaces and modern component systems",
  },
  {
    id: "swe_intern",
    baseTitle: "Software Engineer Intern / Associate",
    fresherTitle: "Software Engineer Intern",
    searchQuery: "Software Engineer Intern",
    titleKeywords: ["intern", "trainee", "graduate", "fresher", "associate software", "junior developer"],
    coreSkills: ["JavaScript", "TypeScript", "Python", "Java", "C++", "SQL", "Git", "React", "Node.js"],
    bonusSkills: ["HTML", "CSS", "REST API", "PostgreSQL", "Docker"],
    remotiveTag: "software-dev",
    summaryHint: "matches foundational programming projects, coursework, and internships",
  },
  {
    id: "ai_ml",
    baseTitle: "AI / Machine Learning Engineer",
    fresherTitle: "Junior ML / AI Engineer",
    seniorTitle: "Senior Machine Learning Engineer",
    searchQuery: "Machine Learning Engineer",
    titleKeywords: ["machine learning", "ai engineer", "ml engineer", "generative ai", "llm", "nlp", "computer vision"],
    coreSkills: ["Python", "PyTorch", "TensorFlow", "Scikit-learn", "Machine Learning", "Deep Learning", "LLM", "LangChain", "RAG", "NLP", "OpenAI"],
    bonusSkills: ["FastAPI", "Docker", "AWS", "SQL", "Pandas", "NumPy"],
    remotiveTag: "data",
    summaryHint: "develops ML models, LLM pipelines, and production inference services",
  },
  {
    id: "data_analyst",
    baseTitle: "Data Analyst",
    fresherTitle: "Junior Data Analyst",
    seniorTitle: "Senior Data Analyst",
    searchQuery: "Data Analyst",
    titleKeywords: ["data analyst", "analytics", "business intelligence", "bi analyst", "reporting analyst"],
    coreSkills: ["SQL", "Python", "Excel", "Power BI", "Tableau", "Pandas", "Looker", "BigQuery"],
    bonusSkills: ["PostgreSQL", "MySQL", "ETL", "A/B Testing", "NumPy", "Snowflake"],
    remotiveTag: "data",
    summaryHint: "transforms datasets into actionable metrics, dashboards, and business insights",
  },
  {
    id: "data_scientist",
    baseTitle: "Data Scientist",
    fresherTitle: "Junior Data Scientist",
    seniorTitle: "Senior Data Scientist",
    searchQuery: "Data Scientist",
    titleKeywords: ["data scientist", "statistical modeling", "predictive analytics"],
    coreSkills: ["Python", "SQL", "Pandas", "NumPy", "Scikit-learn", "Machine Learning", "Tableau"],
    bonusSkills: ["PyTorch", "TensorFlow", "A/B Testing", "Apache Spark", "BigQuery", "NLP"],
    remotiveTag: "data",
    summaryHint: "combines statistical modeling, experimentation, and machine learning",
  },
  {
    id: "data_engineer",
    baseTitle: "Data Engineer",
    fresherTitle: "Junior Data Engineer",
    seniorTitle: "Senior Data Engineer",
    searchQuery: "Data Engineer",
    titleKeywords: ["data engineer", "etl", "data pipeline", "analytics engineer"],
    coreSkills: ["Python", "SQL", "Apache Spark", "Airflow", "dbt", "Snowflake", "BigQuery", "ETL", "PostgreSQL"],
    bonusSkills: ["Kafka", "Docker", "AWS", "GCP", "Terraform", "Kubernetes"],
    remotiveTag: "data",
    summaryHint: "builds reliable ETL/ELT pipelines and analytical data warehouses",
  },
  {
    id: "devops",
    baseTitle: "DevOps / Cloud Engineer",
    fresherTitle: "Junior DevOps / Cloud Engineer",
    seniorTitle: "Senior DevOps / Platform Engineer",
    searchQuery: "DevOps Engineer",
    titleKeywords: ["devops", "cloud engineer", "site reliability", "sre", "platform engineer", "infrastructure"],
    coreSkills: ["Docker", "Kubernetes", "AWS", "GCP", "Azure", "Terraform", "CI/CD", "Linux", "GitHub Actions", "Jenkins"],
    bonusSkills: ["Python", "Go", "Ansible", "Prometheus", "Grafana", "Git"],
    remotiveTag: "devops",
    summaryHint: "automates deployments, containers, CI/CD pipelines, and cloud infrastructure",
  },
  {
    id: "qa",
    baseTitle: "QA / Test Automation Engineer",
    fresherTitle: "Junior QA / SDET Engineer",
    seniorTitle: "Senior QA Automation Engineer",
    searchQuery: "QA Automation Engineer",
    titleKeywords: ["qa", "quality assurance", "sdet", "test automation", "software tester"],
    coreSkills: ["Selenium", "Playwright", "Cypress", "Vitest", "Jest", "JUnit", "PyTest", "Postman", "QA", "Automation Testing"],
    bonusSkills: ["TypeScript", "JavaScript", "Python", "Java", "CI/CD", "SQL"],
    remotiveTag: "qa",
    summaryHint: "ensures release reliability via automated UI, API, and regression suites",
  },
  {
    id: "mobile",
    baseTitle: "Mobile App Developer",
    fresherTitle: "Junior Mobile Developer",
    seniorTitle: "Senior Mobile Engineer",
    searchQuery: "Mobile Developer",
    titleKeywords: ["mobile", "android", "ios", "flutter", "react native", "kotlin", "swift"],
    coreSkills: ["React Native", "Flutter", "Dart", "Android", "Kotlin", "Swift", "iOS"],
    bonusSkills: ["TypeScript", "JavaScript", "REST API", "GraphQL", "Git"],
    remotiveTag: "software-dev",
    summaryHint: "ships cross-platform or native Android/iOS mobile applications",
  },
  {
    id: "cybersecurity",
    baseTitle: "Cybersecurity Analyst",
    fresherTitle: "Junior Security / SOC Analyst",
    seniorTitle: "Senior Security Engineer",
    searchQuery: "Cybersecurity Analyst",
    titleKeywords: ["security", "cybersecurity", "soc analyst", "appsec", "infosec", "penetration"],
    coreSkills: ["OWASP", "SIEM", "Penetration Testing", "Network Security", "SOC", "IAM", "Linux"],
    bonusSkills: ["Python", "AWS", "Docker", "Kubernetes"],
    remotiveTag: "cybersecurity",
    summaryHint: "protects cloud/application workloads through vulnerability assessment and monitoring",
  },
  {
    id: "uiux",
    baseTitle: "UI / UX Product Designer",
    fresherTitle: "Junior UI/UX Designer",
    seniorTitle: "Senior Product Designer",
    searchQuery: "UI UX Designer",
    titleKeywords: ["ui/ux", "ux designer", "ui designer", "product designer", "interaction designer"],
    coreSkills: ["Figma", "Adobe XD", "Sketch", "Wireframing", "Prototyping", "UI Design", "UX Research"],
    bonusSkills: ["HTML", "CSS", "A/B Testing", "Tailwind CSS"],
    remotiveTag: "design",
    summaryHint: "designs user flows, wireframes, prototypes, and high-craft design systems",
  },
  {
    id: "pm",
    baseTitle: "Product Manager",
    fresherTitle: "Associate Product Manager",
    seniorTitle: "Senior Product Manager",
    searchQuery: "Product Manager",
    titleKeywords: ["product manager", "product owner", "associate product", "apm"],
    coreSkills: ["Product Management", "Agile", "Scrum", "Jira", "A/B Testing", "SQL"],
    bonusSkills: ["Figma", "Google Analytics", "Power BI", "Tableau"],
    remotiveTag: "product",
    summaryHint: "defines roadmaps, aligns engineering & design, and tracks product metrics",
  },
  {
    id: "marketing",
    baseTitle: "Digital Marketing Specialist",
    fresherTitle: "Junior Digital Marketer",
    seniorTitle: "Senior Growth Marketing Manager",
    searchQuery: "Digital Marketing",
    titleKeywords: ["marketing", "seo", "growth", "performance marketing", "content strategist"],
    coreSkills: ["SEO", "Google Analytics", "Content Marketing", "Performance Marketing", "CRM"],
    bonusSkills: ["A/B Testing", "Excel", "Salesforce"],
    remotiveTag: "marketing",
    summaryHint: "drives acquisition campaigns, SEO, and funnel conversion analytics",
  },
  {
    id: "business_finance",
    baseTitle: "Business / Financial Analyst",
    fresherTitle: "Junior Business Analyst",
    seniorTitle: "Senior Financial / Business Analyst",
    searchQuery: "Business Analyst",
    titleKeywords: ["business analyst", "financial analyst", "finance", "accountant", "operations analyst"],
    coreSkills: ["Financial Modeling", "Accounting", "Excel", "SQL", "Power BI", "Tableau", "Tally"],
    bonusSkills: ["Python", "Salesforce", "Agile", "Jira"],
    remotiveTag: "finance-legal",
    summaryHint: "bridges business stakeholders, financial reporting, and operational analysis",
  },
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsSkillTerm(corpusLower: string, term: string): boolean {
  const clean = term.trim().toLowerCase();
  if (!clean) return false;
  if (/[^a-z0-9]/i.test(clean)) {
    return corpusLower.includes(clean);
  }
  const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(clean)}($|[^a-z0-9])`, "i");
  return re.test(corpusLower);
}

export function extractSkillsFromCorpus(corpusText: string, explicitSkills: string[]): string[] {
  const seenLower = new Set<string>();
  const collected: string[] = [];
  const push = (skill: string) => {
    const clean = skill.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenLower.has(key)) return;
    seenLower.add(key);
    collected.push(clean);
  };

  for (const s of explicitSkills) push(s);

  const lower = corpusText.toLowerCase();
  for (const term of KNOWN_RESUME_SKILLS) {
    if (containsSkillTerm(lower, term)) {
      push(term);
    }
  }
  return collected;
}

export function buildPortalSearchLinks(
  roleQuery: string,
  location: string,
  level: ExperienceLevel,
  workMode: "any" | "remote" | "onsite" | "hybrid"
): JobPortalSearchLink[] {
  const cleanQuery = roleQuery.trim() || "Software Engineer";
  const validated = validateIndiaRequestedLocation(location || "India");
  const baseLoc = validated.valid ? validated.normalizedLocation : "India";
  const locQuery = /\bindia\b/i.test(baseLoc) ? baseLoc : `${baseLoc}, India`;

  const links: JobPortalSearchLink[] = [];

  // 1. LinkedIn Jobs (India-scoped, past 30 days live postings filter)
  const linkedInUrl = new URL("https://www.linkedin.com/jobs/search/");
  linkedInUrl.searchParams.set("keywords", cleanQuery);
  linkedInUrl.searchParams.set("location", locQuery);
  linkedInUrl.searchParams.set("f_TPR", "r2592000");
  if (workMode === "remote") linkedInUrl.searchParams.set("f_WT", "2");
  else if (workMode === "hybrid") linkedInUrl.searchParams.set("f_WT", "3");
  else if (workMode === "onsite") linkedInUrl.searchParams.set("f_WT", "1");
  if (level === "fresher") linkedInUrl.searchParams.set("f_E", /intern/i.test(cleanQuery) ? "1" : "2");
  else if (level === "entry") linkedInUrl.searchParams.set("f_E", "2");
  links.push({
    portal: "linkedin",
    label: `LinkedIn Jobs India (${cleanQuery})`,
    url: linkedInUrl.toString(),
  });

  // 2. Indeed India (strictly in.indeed.com, active last 14 days)
  const indeedUrl = new URL("https://in.indeed.com/jobs");
  indeedUrl.searchParams.set("q", workMode === "remote" && !/remote/i.test(cleanQuery) ? `${cleanQuery} remote` : cleanQuery);
  indeedUrl.searchParams.set("l", locQuery);
  indeedUrl.searchParams.set("fromage", "14");
  links.push({
    portal: "indeed",
    label: `Indeed India (${cleanQuery})`,
    url: indeedUrl.toString(),
  });

  // 3. Internshala for freshers/interns OR Naukri + Foundit + Wellfound India
  const slug = cleanQuery.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (level === "fresher" && /intern/i.test(cleanQuery)) {
    const internshalaUrl = new URL(`https://internshala.com/internships/${slug.replace(/-intern.*/, "")}-internship/`);
    links.push({
      portal: "internshala",
      label: `Internshala (${cleanRoleLabel(cleanQuery)})`,
      url: internshalaUrl.toString(),
    });
  } else {
    const naukriUrl = new URL(`https://www.naukri.com/${slug}-jobs`);
    const city = baseLoc.split(",")[0]?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (city && city !== "india" && city !== "remote") {
      naukriUrl.pathname = `/${slug}-jobs-in-${city}`;
    }
    naukriUrl.searchParams.set("jobAge", "30");
    links.push({
      portal: "naukri",
      label: `Naukri (${cleanQuery})`,
      url: naukriUrl.toString(),
    });

    const founditUrl = new URL("https://www.foundit.in/srp/results");
    founditUrl.searchParams.set("query", cleanQuery);
    founditUrl.searchParams.set("locations", locQuery);
    links.push({
      portal: "foundit",
      label: `Foundit India (${cleanQuery})`,
      url: founditUrl.toString(),
    });
  }

  const glassdoorUrl = new URL("https://www.glassdoor.co.in/Job/jobs.htm");
  glassdoorUrl.searchParams.set("sc.keyword", cleanQuery);
  glassdoorUrl.searchParams.set("locKeyword", locQuery);
  links.push({
    portal: "glassdoor",
    label: `Glassdoor India (${cleanQuery})`,
    url: glassdoorUrl.toString(),
  });

  links.push({
    portal: "wellfound",
    label: `Wellfound India (${cleanQuery})`,
    url: `https://wellfound.com/role/l/${slug}/india`,
  });

  return links;
}

function cleanRoleLabel(query: string): string {
  return query.trim();
}

function inferExperienceLevelWithUploadedText(
  resume: BuilderResumePayload,
  uploadedText?: string
): ExperienceLevel {
  const baseLevel = resolveAtsExperienceLevel(resume);
  if (resume.experience.length > 0 || !uploadedText) {
    return baseLevel;
  }
  const yrMatches = Array.from(uploadedText.matchAll(/\b(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|exp)?/gi));
  const maxYrs = yrMatches.reduce((max, m) => Math.max(max, Number(m[1]) || 0), 0);
  if (maxYrs >= 6) return "senior";
  if (maxYrs >= 2) return "experienced";
  if (maxYrs >= 1) return "entry";
  if (/\b(?:senior|staff|principal|lead)\b/i.test(uploadedText) && !/\bintern\b/i.test(uploadedText)) {
    return "experienced";
  }
  return baseLevel;
}

function detectLocationFromResume(resume: BuilderResumePayload, uploadedText?: string, explicitLocation?: string): string {
  if (explicitLocation?.trim()) {
    const validated = validateIndiaRequestedLocation(explicitLocation);
    return validated.valid ? validated.normalizedLocation : "India";
  }
  if (resume.personal.location?.trim() && isJobLocationInIndia(resume.personal.location)) {
    return resume.personal.location.trim();
  }
  if (uploadedText) {
    const match = uploadedText.match(INDIA_LOCATION_PATTERN);
    if (match?.[1]) return match[1];
  }
  return "India";
}

function extractUploadedRoleHint(uploadedText?: string): string {
  if (!uploadedText) return "";
  const firstLines = uploadedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 6);
  for (const line of firstLines) {
    if (line.includes("@") || /^\+?\d[\d\s-]{6,}$/.test(line)) continue;
    const dashMatch = line.match(/^.+?\s[-|–—]\s(.{4,70})$/);
    if (dashMatch?.[1]) return dashMatch[1].trim();
    if (
      line.length >= 4 &&
      line.length <= 65 &&
      /\b(engineer|developer|analyst|scientist|architect|designer|manager|intern|consultant|specialist|administrator)\b/i.test(line)
    ) {
      return line;
    }
  }
  return "";
}

export function buildRoleSuggestionsFromResume(input: {
  resume: BuilderResumePayload;
  targetRole?: string | null;
  uploadedText?: string;
  preferredRole?: string;
  location?: string;
  workMode?: "any" | "remote" | "onsite" | "hybrid";
}): {
  experienceLevel: ExperienceLevel;
  detectedLocation: string;
  detectedSkills: string[];
  suggestedRoles: RoleSuggestion[];
  topRemotiveTag: string;
} {
  const { resume, targetRole, uploadedText, preferredRole, workMode = "any" } = input;
  const experienceLevel = inferExperienceLevelWithUploadedText(resume, uploadedText);
  const detectedLocation = detectLocationFromResume(resume, uploadedText, input.location);

  const explicitSkills = [
    ...resume.skills.flatMap((g) => g.skills),
    ...resume.projects.flatMap((p) => p.technologies),
  ];

  const fullCorpus = [
    resume.personal.jobTitle,
    targetRole || "",
    resume.summary,
    ...resume.experience.map((e) => `${e.jobTitle} ${e.company} ${e.description} ${e.bullets.join(" ")}`),
    ...resume.projects.map((p) => `${p.title} ${p.description} ${p.technologies.join(" ")} ${p.bullets.join(" ")}`),
    ...resume.education.map((ed) => `${ed.degree} ${ed.fieldOfStudy} ${ed.details}`),
    ...resume.certifications.map((c) => `${c.name} ${c.issuer}`),
    uploadedText || "",
  ]
    .filter(Boolean)
    .join("\n");

  const detectedSkills = extractSkillsFromCorpus(fullCorpus, explicitSkills);
  const detectedSkillsLower = new Set(detectedSkills.map((s) => s.toLowerCase()));
  const titleHintText = [
    preferredRole || "",
    resume.personal.jobTitle || "",
    targetRole || "",
    (resume.summary || "").slice(0, 120),
    ...resume.experience.map((e) => e.jobTitle),
    extractUploadedRoleHint(uploadedText),
  ]
    .join(" ")
    .toLowerCase();

  const hasFrontendSignal = ["react", "next.js", "vue", "angular", "svelte", "html", "css", "tailwind css"].some(
    (s) => detectedSkillsLower.has(s) || containsSkillTerm(fullCorpus.toLowerCase(), s)
  );
  const hasBackendSignal = [
    "node.js", "express", "nestjs", "python", "django", "fastapi", "flask", "java", "spring boot", "go", "postgresql", "mysql", "mongodb", "rest api",
  ].some((s) => detectedSkillsLower.has(s) || containsSkillTerm(fullCorpus.toLowerCase(), s));

  const scored: Array<{
    score: number;
    def: RoleProfileDefinition;
    matched: string[];
    missing: string[];
  }> = [];

  for (const def of ROLE_DEFINITIONS) {
    if (def.id === "swe_intern" && experienceLevel !== "fresher" && experienceLevel !== "entry") {
      continue;
    }

    const matchedCore = def.coreSkills.filter(
      (s) => detectedSkillsLower.has(s.toLowerCase()) || containsSkillTerm(fullCorpus.toLowerCase(), s)
    );
    const matchedBonus = def.bonusSkills.filter(
      (s) => detectedSkillsLower.has(s.toLowerCase()) || containsSkillTerm(fullCorpus.toLowerCase(), s)
    );
    const matchedAll = Array.from(new Set([...matchedCore, ...matchedBonus]));
    const missingCore = def.coreSkills.filter((s) => !matchedAll.some((m) => m.toLowerCase() === s.toLowerCase()));

    const titleHit = def.titleKeywords.some((kw) => titleHintText.includes(kw));
    const explicitTargetText = `${preferredRole || ""} ${resume.personal.jobTitle || ""} ${targetRole || ""}`.toLowerCase();
    const explicitTargetHit = explicitTargetText.trim().length > 0 && def.titleKeywords.some((kw) => explicitTargetText.includes(kw));
    const coreRatio = matchedCore.length / Math.max(1, Math.min(4, def.coreSkills.length));
    const bonusRatio = matchedBonus.length / Math.max(1, Math.min(3, def.bonusSkills.length));

    let rawScore = Math.round(coreRatio * 65 + bonusRatio * 20 + (explicitTargetHit ? 36 : titleHit ? 20 : 0));
    if (matchedCore.length === 0 && !titleHit) {
      rawScore = 0;
    } else {
      rawScore = Math.min(98, Math.max(38, rawScore));
      if (def.id === "fullstack") {
        if (hasFrontendSignal && hasBackendSignal) {
          rawScore = Math.min(98, rawScore + 5);
        } else if (!/full\s*-?\s*stack/i.test(titleHintText)) {
          rawScore = Math.max(24, rawScore - 16);
        }
      }
    }

    if (rawScore > 0) {
      scored.push({
        score: rawScore,
        def,
        matched: matchedAll,
        missing: missingCore.slice(0, 4),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  const selected = scored.slice(0, 3);
  const topRemotiveTag = selected[0]?.def.remotiveTag || "software-dev";

  const suggestedRoles: RoleSuggestion[] = selected.map(({ score, def, matched, missing }) => {
    const roleTitle =
      experienceLevel === "fresher" && def.fresherTitle
        ? def.fresherTitle
        : experienceLevel === "senior" && def.seniorTitle
          ? def.seniorTitle
          : def.baseTitle;

    const reasonParts: string[] = [];
    if (matched.length > 0) {
      reasonParts.push(`Matches verified resume skills (${matched.slice(0, 5).join(", ")})`);
    }
    if (titleHintText && def.titleKeywords.some((kw) => titleHintText.includes(kw))) {
      reasonParts.push("aligns with your headline/experience titles");
    }
    if (reasonParts.length === 0) {
      reasonParts.push(`Fits a profile that ${def.summaryHint}`);
    }

    return {
      roleTitle,
      searchQuery: def.searchQuery,
      matchScore: score,
      matchedSkills: matched.slice(0, 8),
      skillsToStrengthen: missing,
      reason: `${reasonParts.join(" and ")}.`,
      portalLinks: buildPortalSearchLinks(def.searchQuery, detectedLocation, experienceLevel, workMode),
    };
  });

  // Fallback for non-tech or sparse uploaded resumes (use explicit title/preferredRole/field of study)
  if (suggestedRoles.length === 0) {
    const fallbackTitle =
      preferredRole?.trim() ||
      resume.personal.jobTitle?.trim() ||
      targetRole?.trim() ||
      resume.experience[0]?.jobTitle?.trim() ||
      extractUploadedRoleHint(uploadedText) ||
      (resume.education[0]?.fieldOfStudy ? `${resume.education[0].fieldOfStudy} Associate` : "") ||
      "Software Engineer";

    suggestedRoles.push({
      roleTitle: fallbackTitle,
      searchQuery: fallbackTitle,
      matchScore: detectedSkills.length > 0 ? 60 : 50,
      matchedSkills: detectedSkills.slice(0, 6),
      skillsToStrengthen: [],
      reason: `Derived from your ${uploadedText ? "uploaded resume content and " : ""}profile headline/experience details.`,
      portalLinks: buildPortalSearchLinks(fallbackTitle, detectedLocation, experienceLevel, workMode),
    });
  } else if (
    preferredRole?.trim() &&
    !suggestedRoles.some((r) => r.roleTitle.toLowerCase().includes(preferredRole.trim().toLowerCase()))
  ) {
    const cleanPref = preferredRole.trim();
    suggestedRoles.unshift({
      roleTitle: cleanPref,
      searchQuery: cleanPref,
      matchScore: Math.max(55, (suggestedRoles[0]?.matchScore || 70) - 5),
      matchedSkills: detectedSkills.slice(0, 6),
      skillsToStrengthen: [],
      reason: `Matches your requested target role "${cleanPref}" alongside your resume skills.`,
      portalLinks: buildPortalSearchLinks(cleanPref, detectedLocation, experienceLevel, workMode),
    });
    suggestedRoles.splice(4);
  }

  return {
    experienceLevel,
    detectedLocation,
    detectedSkills,
    suggestedRoles,
    topRemotiveTag,
  };
}

interface CachedFeedEntry {
  expiresAt: number;
  items: RawExternalJob[];
}

interface RawExternalJob {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  employmentType: string;
  salary?: string;
  postedAt?: string;
  url: string;
  source: "Remotive" | "Himalayas" | "Arbeitnow" | "Jobicy";
  searchableText: string;
  tags: string[];
}

const FEED_CACHE = new Map<string, CachedFeedEntry>();
const FEED_CACHE_TTL_MS = 10 * 60 * 1000;

function stripHtmlTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function sanitizeHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    parsed.protocol = "https:";
    return parsed.toString();
  } catch {
    return null;
  }
}

async function fetchJsonWithCache(
  cacheKey: string,
  url: string,
  fetchImpl: typeof fetch,
  mapper: (json: any) => RawExternalJob[]
): Promise<RawExternalJob[]> {
  const now = Date.now();
  const cached = FEED_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.items;
  }
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "GetHiredStudio/1.0" },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return cached?.items ?? [];
    const json = await res.json();
    const mapped = mapper(json);
    FEED_CACHE.set(cacheKey, { expiresAt: now + FEED_CACHE_TTL_MS, items: mapped });
    return mapped;
  } catch {
    return cached?.items ?? [];
  }
}

export async function fetchLivePublicJobOpenings(input: {
  suggestedRoles: RoleSuggestion[];
  detectedSkills: string[];
  detectedLocation: string;
  workMode: "any" | "remote" | "onsite" | "hybrid";
  remotiveTag: string;
  fetchImpl?: typeof fetch;
}): Promise<LiveJobOpening[]> {
  const { suggestedRoles, detectedSkills, detectedLocation, workMode, remotiveTag, fetchImpl } = input;
  const activeFetch = fetchImpl ?? (env.nodeEnv === "test" ? null : fetch);
  if (!activeFetch) return [];

  const primaryQuery = suggestedRoles[0]?.searchQuery || "Software Engineer";
  const shortTag = (detectedSkills[0] || primaryQuery.split(/\s+/)[0] || "software").toLowerCase();

  const remotiveUrl = new URL("https://remotive.com/api/remote-jobs");
  remotiveUrl.searchParams.set("category", remotiveTag || "software-dev");
  remotiveUrl.searchParams.set("search", primaryQuery);
  remotiveUrl.searchParams.set("limit", "15");

  const himalayasUrl = new URL("https://himalayas.app/jobs/api/search");
  himalayasUrl.searchParams.set("keyword", primaryQuery);
  himalayasUrl.searchParams.set("limit", "15");

  const arbeitnowUrl = "https://www.arbeitnow.com/api/job-board-api";

  const jobicyUrl = new URL("https://jobicy.com/api/v2/remote-jobs");
  jobicyUrl.searchParams.set("count", "20");
  if (/^[a-z0-9-]+$/i.test(shortTag)) {
    jobicyUrl.searchParams.set("tag", shortTag);
  }

  const [remotiveJobs, himalayasJobs, arbeitnowJobs, jobicyJobs] = await Promise.all([
    fetchJsonWithCache(`remotive:${remotiveTag}:${primaryQuery.toLowerCase()}`, remotiveUrl.toString(), activeFetch, (json) => {
      const list = Array.isArray(json?.jobs) ? json.jobs : [];
      const out: RawExternalJob[] = [];
      for (const j of list) {
        const cleanUrl = sanitizeHttpUrl(j?.url);
        if (!cleanUrl || !j?.title || !j?.company_name) continue;
        const tags = Array.isArray(j.tags) ? j.tags.map(String) : [];
        out.push({
          id: `remotive-${String(j.id ?? cleanUrl)}`,
          title: String(j.title).trim(),
          company: String(j.company_name).trim(),
          location: String(j.candidate_required_location || "Remote (Worldwide)").trim(),
          remote: true,
          employmentType: String(j.job_type || "full_time").replace(/_/g, " "),
          salary: typeof j.salary === "string" && j.salary.trim() ? j.salary.trim() : undefined,
          postedAt: typeof j.publication_date === "string" ? j.publication_date.slice(0, 10) : undefined,
          url: cleanUrl,
          source: "Remotive",
          tags,
          searchableText: `${j.title} ${tags.join(" ")} ${stripHtmlTags(String(j.description || "")).slice(0, 600)}`.toLowerCase(),
        });
      }
      return out;
    }),
    fetchJsonWithCache(`himalayas:${primaryQuery.toLowerCase()}`, himalayasUrl.toString(), activeFetch, (json) => {
      const list = Array.isArray(json?.jobs) ? json.jobs : [];
      const out: RawExternalJob[] = [];
      for (const j of list) {
        const cleanUrl = sanitizeHttpUrl(j?.applicationLink || j?.guid);
        const companyName =
          typeof j?.companyName === "string"
            ? j.companyName
            : typeof j?.company?.name === "string"
              ? j.company.name
              : "";
        if (!cleanUrl || !j?.title || !companyName) continue;
        const restrictions = Array.isArray(j?.locationRestrictions) ? j.locationRestrictions.map(String) : [];
        const categories = Array.isArray(j?.categories) ? j.categories.map(String) : [];
        const salary =
          typeof j?.minimumSalary === "number" && typeof j?.maximumSalary === "number"
            ? `${j.salaryCurrency || "USD"} ${j.minimumSalary.toLocaleString()}-${j.maximumSalary.toLocaleString()}`
            : undefined;
        out.push({
          id: `himalayas-${String(j.guid ?? j.title)}`,
          title: String(j.title).trim(),
          company: companyName.trim(),
          location: restrictions.length > 0 ? restrictions.slice(0, 3).join(", ") : "Remote",
          remote: true,
          employmentType: String(j.employmentType || "Full-time"),
          salary,
          postedAt: typeof j.pubDate === "number" ? new Date(j.pubDate * 1000).toISOString().slice(0, 10) : undefined,
          url: cleanUrl,
          source: "Himalayas",
          tags: categories,
          searchableText: `${j.title} ${categories.join(" ")} ${String(j.excerpt || "")}`.toLowerCase(),
        });
      }
      return out;
    }),
    fetchJsonWithCache("arbeitnow:all", arbeitnowUrl, activeFetch, (json) => {
      const list = Array.isArray(json?.data) ? json.data : [];
      const out: RawExternalJob[] = [];
      for (const j of list.slice(0, 100)) {
        const cleanUrl = sanitizeHttpUrl(j?.url);
        if (!cleanUrl || !j?.title || !j?.company_name) continue;
        const tags = Array.isArray(j.tags) ? j.tags.map(String) : [];
        const jobTypes = Array.isArray(j.job_types) ? j.job_types.map(String) : [];
        out.push({
          id: `arbeitnow-${String(j.slug ?? cleanUrl)}`,
          title: String(j.title).trim(),
          company: String(j.company_name).trim(),
          location: String(j.location || (j.remote ? "Remote" : "On-site")).trim(),
          remote: Boolean(j.remote),
          employmentType: jobTypes[0] || "Full-time",
          postedAt: typeof j.created_at === "number" ? new Date(j.created_at * 1000).toISOString().slice(0, 10) : undefined,
          url: cleanUrl,
          source: "Arbeitnow",
          tags,
          searchableText: `${j.title} ${tags.join(" ")} ${stripHtmlTags(String(j.description || "")).slice(0, 600)}`.toLowerCase(),
        });
      }
      return out;
    }),
    fetchJsonWithCache(`jobicy:${shortTag}`, jobicyUrl.toString(), activeFetch, (json) => {
      const list = Array.isArray(json?.jobs) ? json.jobs : [];
      const out: RawExternalJob[] = [];
      for (const j of list) {
        const cleanUrl = sanitizeHttpUrl(j?.url);
        if (!cleanUrl || !j?.jobTitle || !j?.companyName) continue;
        const salary =
          typeof j?.salaryMin === "number" && typeof j?.salaryMax === "number"
            ? `${j.salaryCurrency || "USD"} ${j.salaryMin.toLocaleString()}-${j.salaryMax.toLocaleString()}`
            : undefined;
        const industries = Array.isArray(j.jobIndustry) ? j.jobIndustry.map(String) : [];
        out.push({
          id: `jobicy-${String(j.id ?? cleanUrl)}`,
          title: String(j.jobTitle).trim(),
          company: String(j.companyName).trim(),
          location: String(j.jobGeo || "Remote").trim(),
          remote: true,
          employmentType: Array.isArray(j.jobType) && j.jobType[0] ? String(j.jobType[0]) : "Full-time",
          salary,
          postedAt: typeof j.pubDate === "string" ? j.pubDate.slice(0, 10) : undefined,
          url: cleanUrl,
          source: "Jobicy",
          tags: industries,
          searchableText: `${j.jobTitle} ${industries.join(" ")} ${stripHtmlTags(String(j.jobExcerpt || ""))}`.toLowerCase(),
        });
      }
      return out;
    }),
  ]);

  const combined = [...remotiveJobs, ...himalayasJobs, ...arbeitnowJobs, ...jobicyJobs];
  const deduped: Array<{ score: number; opening: LiveJobOpening }> = [];
  const seenKeys = new Set<string>();
  const locLower = detectedLocation.toLowerCase();

  for (const job of combined) {
    // Only allow jobs located in India (US/global companies hiring in India are allowed; US/other foreign jobs are rejected)
    if (!isJobLocationInIndia(job.location)) {
      continue;
    }
    if (workMode === "onsite" && job.remote && !locLower.includes("remote")) {
      // Keep non-remote postings prioritized if explicitly requesting onsite
      if (!job.location.toLowerCase().includes(locLower.split(",")[0] || "")) {
        continue;
      }
    }
    const dedupeKey = `${job.title.toLowerCase()}::${job.company.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    let bestRole = suggestedRoles[0]?.roleTitle || primaryQuery;
    let roleHitScore = 0;
    const jobTitleLower = job.title.toLowerCase();

    for (const role of suggestedRoles) {
      const tokens = role.searchQuery
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !["and", "the", "for", "junior", "senior"].includes(t));
      const matchedTokens = tokens.filter((t) => jobTitleLower.includes(t));
      if (matchedTokens.length > roleHitScore) {
        roleHitScore = matchedTokens.length;
        bestRole = role.roleTitle;
      }
    }

    const matchedSkills = detectedSkills.filter(
      (sk) => containsSkillTerm(job.searchableText, sk) || job.tags.some((t) => t.toLowerCase() === sk.toLowerCase())
    );

    const relevanceScore = roleHitScore * 15 + matchedSkills.length * 8 + (jobTitleLower.includes("intern") ? 2 : 0);
    if (roleHitScore === 0 && matchedSkills.length < 2) {
      continue;
    }

    const cityHint = locLower.split(",")[0]?.trim();
    const locBonus =
      cityHint && cityHint !== "remote / global" && job.location.toLowerCase().includes(cityHint) ? 10 : 0;

    deduped.push({
      score: relevanceScore + locBonus,
      opening: {
        id: job.id,
        title: job.title,
        company: job.company,
        location: job.location,
        remote: job.remote,
        employmentType: job.employmentType,
        ...(job.salary ? { salary: job.salary } : {}),
        ...(job.postedAt ? { postedAt: job.postedAt } : {}),
        url: job.url,
        source: job.source,
        matchedRole: bestRole,
        matchedSkills: matchedSkills.slice(0, 6),
      },
    });
  }

  deduped.sort((a, b) => b.score - a.score);
  const topCandidates = deduped.slice(0, 10).map((entry) => entry.opening);
  if (!fetchImpl && env.nodeEnv !== "test" && topCandidates.length > 0) {
    const liveFlags = await Promise.all(topCandidates.map((op) => isJobPostingLive(op.url, fetch)));
    return topCandidates.filter((_, idx) => liveFlags[idx]).slice(0, 6);
  }
  return topCandidates.slice(0, 6);
}

export async function suggestRoleAndJobOpeningsTool(input: {
  resumeId: string;
  userId: string;
  preferredRole?: string;
  location?: string;
  workMode?: "any" | "remote" | "onsite" | "hybrid";
  fetchImpl?: typeof fetch;
}): Promise<JobOpeningsSuggestionResult> {
  const { resume, metadata } = await getResumeTool(input.resumeId, input.userId);
  const workMode = input.workMode || "any";
  const uploadedText = metadata.uploadedExtractedText || undefined;

  const {
    experienceLevel,
    detectedLocation,
    detectedSkills,
    suggestedRoles,
    topRemotiveTag,
  } = buildRoleSuggestionsFromResume({
    resume,
    targetRole: metadata.targetRole,
    uploadedText,
    preferredRole: input.preferredRole,
    location: input.location,
    workMode,
  });

  const liveOpenings = await fetchLivePublicJobOpenings({
    suggestedRoles,
    detectedSkills,
    detectedLocation,
    workMode,
    remotiveTag: topRemotiveTag,
    fetchImpl: input.fetchImpl,
  });

  const portalSearchLinks = suggestedRoles.flatMap((r) => r.portalLinks).slice(0, 9);

  const explicitLocInvalid =
    Boolean(input.location?.trim()) && !validateIndiaRequestedLocation(input.location!).valid;

  return {
    resumeSource: metadata.sourceType === "uploaded" ? "uploaded" : resume.sourceType,
    ...(metadata.uploadedFileName ? { uploadedFileName: metadata.uploadedFileName } : {}),
    experienceLevel,
    detectedLocation,
    workMode,
    detectedSkills: detectedSkills.slice(0, 20),
    suggestedRoles,
    liveOpenings,
    portalSearchLinks,
    liveFeedStatus: liveOpenings.length > 0 ? "live" : "offline_or_empty",
    disclaimer: explicitLocInvalid
      ? "Only job openings located in India (including India offices of US and global companies) are provided. Showing matching roles and live India job-board links instead of non-India locations."
      : liveOpenings.length > 0
        ? "Live openings shown above are filtered strictly to jobs located in India (including India offices of US/global companies), alongside direct India job-board links."
        : "Use the direct India job-board search links above (LinkedIn India, Indeed India, Naukri, Foundit, Glassdoor India, Wellfound/Internshala) to view live openings in India matching your resume.",
  };
}
