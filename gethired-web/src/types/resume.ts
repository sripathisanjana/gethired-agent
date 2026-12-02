export type SkillCategory =
  | "languages"
  | "frontend"
  | "backend"
  | "database"
  | "cloud"
  | "devops"
  | "testing"
  | "ai"
  | "operatingSystems"
  | "mobile"
  | "tools"
  | "softSkills"
  | "miscellaneous";

export type SectionKey =
  | "personal"
  | "summary"
  | "skills"
  | "experience"
  | "internships"
  | "education"
  | "projects"
  | "certifications"
  | "languages"
  | "achievements"
  | "publications"
  | "volunteer"
  | "leadership"
  | "interests"
  | "references"
  | string;

export interface ResumeTheme {
  fontFamily: string;
  headingFont?: string;
  fontSize: number;
  lineHeight: number;
  primaryColor: string;
  headingColor?: string;
  nameColor?: string;
  textColor?: string;
  sectionSpacing: number;
  margin: number;
  sidebarWidth?: number;
}

export interface BuilderPersonalInfo {
  fullName: string;
  jobTitle: string;
  email: string;
  phone: string;
  location: string;
  website: string;
  linkedin: string;
  github: string;
  photoUrl?: string;
}

export interface BuilderExperienceItem {
  id: string;
  jobTitle: string;
  company: string;
  location: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  employmentType?: string;
  description: string;
  bullets: string[];
}

export interface BuilderEducationItem {
  id: string;
  institution: string;
  degree: string;
  fieldOfStudy: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  details: string;
}

export interface BuilderProjectItem {
  id: string;
  title: string;
  role: string;
  link: string;
  startDate: string;
  endDate: string;
  isOngoing: boolean;
  description: string;
  bullets: string[];
  technologies: string[];
}

export interface BuilderSkillGroup {
  id: string;
  name: string;
  skills: string[];
}

export interface BuilderCertificationItem {
  id: string;
  name: string;
  issuer: string;
  date: string;
  link: string;
}

export interface BuilderLanguageItem {
  id: string;
  language: string;
  proficiency: string;
}

export interface BuilderAchievementItem {
  id: string;
  title: string;
  date: string;
  description: string;
}

export interface BuilderReferenceItem {
  id: string;
  name: string;
  jobTitle: string;
  company: string;
  email: string;
  phone: string;
}

export interface BuilderCustomSection {
  id: string;
  title: string;
  content?: string;
  items?: string[];
}

export interface CanonicalResume {
  parser_metadata?: {
    parser?: string;
    version?: string;
    extraction_status?: "complete" | "partial" | "empty" | "suspiciously_short";
    source_text_length?: number;
    page_count?: number;
    warnings?: string[];
  };
  candidate?: {
    candidate_type?: "fresher" | "entry_level" | "experienced" | null;
    candidate_type_evidence?: string | null;
  };
  contact_information?: Record<string, unknown>;
  professional_summary?: {
    raw_text?: string | null;
    target_role?: string | null;
    technical_skills_mentioned?: string[];
    generic_statements?: string[];
  };
  skills?: {
    categorized?: Record<string, string[]>;
    normalized?: string[];
    evidence?: unknown[];
  };
  education?: unknown[];
  internship_experience?: unknown[];
  professional_experience?: unknown[];
  projects?: unknown[];
  certifications?: unknown[];
  achievements?: unknown[];
  languages?: Array<{ id?: string; language: string; proficiency?: string }>;
  custom_sections?: Array<{
    id?: string;
    title: string;
    section_type?: "skills" | "bullets" | "text" | "key_value";
    items?: string[];
    content?: string | null;
  }>;
  detected_order?: string[];
}

export interface BuilderResume {
  id: string;
  atsScore: number | null;
  experienceLevel: "fresher" | "entry" | "experienced" | "senior" | null;
  scoreStatus: "awaiting_confirmation" | "confirmed" | null;
  title: string;
  templateId: string;
  createdAt: number;
  updatedAt: number;
  sourceType: "built" | "uploaded";
  theme: ResumeTheme;
  sectionOrder: SectionKey[];
  hiddenSections: string[];
  sectionTitles: Record<string, string>;
  customSections: BuilderCustomSection[];
  personal: BuilderPersonalInfo;
  summary: string;
  experience: BuilderExperienceItem[];
  education: BuilderEducationItem[];
  projects: BuilderProjectItem[];
  skills: BuilderSkillGroup[];
  certifications: BuilderCertificationItem[];
  languages: BuilderLanguageItem[];
  achievements: BuilderAchievementItem[];
  interests: string;
  references: BuilderReferenceItem[];
}

export interface ResumeSummaryItem {
  id: string;
  name: string;
  targetRole: string | null;
  template: string;
  experienceLevel: string | null;
  completionPercentage: number;
  createdAt: string;
  updatedAt: string;
}

export type ProposalStatus = "pending" | "applied" | "rejected";
export type ProposalOperation = "add" | "update" | "remove" | "replace";

export interface AiProposal {
  proposalId: string;
  resumeId: string;
  userId: string;
  conversationId?: string | null;
  section: string;
  operation: ProposalOperation;
  targetId?: string | null;
  existingContent: unknown;
  proposedContent: unknown;
  changes: Record<string, unknown>;
  explanation: string;
  status: ProposalStatus;
  baseVersion: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiNavigationAction {
  type: "open_url";
  platform: "linkedin" | "github";
  url: string;
  label: string;
  source?: "resume" | "query" | "search";
}

export interface JobPortalSearchLink {
  portal: "linkedin" | "indeed" | "naukri" | "glassdoor" | "foundit" | "wellfound" | "internshala";
  label: string;
  url: string;
}

export interface RoleSuggestionItem {
  roleTitle: string;
  searchQuery: string;
  matchScore: number;
  matchedSkills: string[];
  skillsToStrengthen: string[];
  reason: string;
  portalLinks: JobPortalSearchLink[];
}

export interface LiveJobOpeningItem {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  employmentType: string;
  salary?: string;
  postedAt?: string;
  url: string;
  source: string;
  matchedRole: string;
  matchedSkills: string[];
}

export interface AiJobSuggestions {
  resumeSource: "uploaded" | "built";
  uploadedFileName?: string;
  experienceLevel: "fresher" | "entry" | "experienced" | "senior";
  detectedLocation: string;
  workMode: "any" | "remote" | "onsite" | "hybrid";
  detectedSkills: string[];
  suggestedRoles: RoleSuggestionItem[];
  liveOpenings: LiveJobOpeningItem[];
  portalSearchLinks: JobPortalSearchLink[];
  liveFeedStatus: "live" | "offline_or_empty";
  disclaimer: string;
}

export interface NormalizedJobListing {
  title: string;
  company_name: string;
  location: string;
  posted_at: string | null;
  apply_link: string;
  source?: string;
}

export interface AiJobSearchResult {
  role: string;
  location: string;
  jobs: NormalizedJobListing[];
  portal_links?: JobPortalSearchLink[];
  next_page_token: string | null;
  cached: boolean;
  error?: "MISSING_API_KEY" | "INVALID_API_KEY" | "RATE_LIMIT_REACHED" | "NETWORK_ERROR" | "NO_RESULTS" | "LOCATION_NOT_SUPPORTED";
  message: string;
}

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  proposalIds?: string[];
  actions?: AiNavigationAction[];
  jobSuggestions?: AiJobSuggestions;
  jobSearch?: AiJobSearchResult;
  createdAt: string;
}

export interface ResumeVersion {
  id: string;
  resumeId: string;
  versionNumber: number;
  label: string;
  changeDescription: string;
  resumeData: BuilderResume | null;
  createdBy: string | null;
  createdAt: string;
}

export interface JdTailorAnalysis {
  jobDescriptionId: string;
  matchScore: number;
  matchedKeywords: string[];
  missingKeywords: string[];
  relevantExperienceIds: string[];
  manualSkillRecommendations: string[];
  guidance: string[];
}

export const DEFAULT_SECTION_ORDER: SectionKey[] = [
  "personal",
  "summary",
  "experience",
  "education",
  "skills",
  "projects",
];

export const DEFAULT_SECTION_TITLES: Record<string, string> = {
  personal: "Personal Info",
  summary: "Professional Summary",
  experience: "Work Experience",
  internships: "Internships",
  education: "Education",
  skills: "Skills",
  projects: "Projects",
  certifications: "Certifications",
  languages: "Languages",
  achievements: "Achievements",
  publications: "Publications",
  volunteer: "Volunteer Experience",
  leadership: "Leadership",
  interests: "Interests",
  references: "References",
  theme: "Theme & Styling",
};
