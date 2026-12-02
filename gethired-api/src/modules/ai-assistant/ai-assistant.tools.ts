import { tool } from "ai";
import { z } from "zod";
import { ALLOWED_TEMPLATE_IDS, SUPPORTED_OPERATIONS, SUPPORTED_SECTIONS, type StoredProposal } from "./ai-assistant.schemas";
import {
  analyzeJobDescriptionTool,
  applyApprovedEditTool,
  applyResumeEditTool,
  ATS_SECTION_WEIGHTS,
  computeBaselineAtsScore,
  createEditProposalTool,
  declineEditProposalTool,
  generateResumePDFTool,
  getAtsScoreTool,
  getPendingProposalsTool,
  getProposalTool,
  getResumeSectionTool,
  getResumeTool,
  manageResumeSectionTool,
  mapProposalRow,
  moveResumeContentTool,
  normalizeSocialProfileUrl,
  proposeResumeEditTool,
  rejectResumeEditTool,
  resolveProfileLinkTool,
  undoResumeEditTool,
} from "./ai-assistant.tool-executor";
import {
  buildPortalSearchLinks,
  buildRoleSuggestionsFromResume,
  extractSkillsFromCorpus,
  fetchLivePublicJobOpenings,
  suggestRoleAndJobOpeningsTool,
} from "./ai-assistant.job-openings";
import { searchJobs } from "@/modules/jobs/job-search.service";

export {
  analyzeJobDescriptionTool,
  applyApprovedEditTool,
  applyResumeEditTool,
  ATS_SECTION_WEIGHTS,
  buildPortalSearchLinks,
  buildRoleSuggestionsFromResume,
  computeBaselineAtsScore,
  createEditProposalTool,
  declineEditProposalTool,
  extractSkillsFromCorpus,
  fetchLivePublicJobOpenings,
  generateResumePDFTool,
  getAtsScoreTool,
  getPendingProposalsTool,
  getProposalTool,
  getResumeSectionTool,
  getResumeTool,
  manageResumeSectionTool,
  mapProposalRow,
  moveResumeContentTool,
  normalizeSocialProfileUrl,
  proposeResumeEditTool,
  rejectResumeEditTool,
  resolveProfileLinkTool,
  searchJobs,
  suggestRoleAndJobOpeningsTool,
  undoResumeEditTool,
};

export function buildVercelAiToolset(context: {
  resumeId: string;
  userId: string;
  conversationId?: string;
  onProposalCreated?: (proposal: StoredProposal) => void;
}) {
  return {
    get_resume: tool({
      description:
        "Retrieve the authenticated user's complete existing structured resume data, metadata, template, and latest version.",
      inputSchema: z.object({}),
      execute: async () => getResumeTool(context.resumeId, context.userId),
    }),

    get_resume_section: tool({
      description: `Retrieve a specific resume section before editing. Allowed sections: ${SUPPORTED_SECTIONS.join(", ")}.`,
      inputSchema: z.object({
        sectionName: z.string().min(1).describe("Name of the resume section to read"),
      }),
      execute: async ({ sectionName }) =>
        getResumeSectionTool(context.resumeId, context.userId, sectionName),
    }),

    create_edit_proposal: tool({
      description:
        "Create a pending structured resume edit proposal for explicit user approval. Does NOT modify the saved resume. To add a bullet point or sub-detail UNDER an existing experience, internship, project, education, or custom section item, pass targetId (item id, exp_1/proj_1, or role/project title) and put new bullets in addBullets (or addDetails for education, addItems for customSections) using operation: 'update' (or 'add' with targetId) so existing bullets are preserved. Use operation: 'add' without targetId ONLY when creating a brand new entry. Use section: 'sectionOrder' with { sectionOrder: [...] } to reorder sections. Never invent facts.",
      inputSchema: z.object({
        section: z.enum(SUPPORTED_SECTIONS),
        operation: z.enum(SUPPORTED_OPERATIONS),
        targetId: z
          .string()
          .nullable()
          .optional()
          .describe("Existing entry id, prefix_N (exp_1/proj_1/intern_1/edu_1), or title/company when updating, adding bullets under, or removing an item"),
        proposedData: z
          .record(z.string(), z.unknown())
          .describe(
            "Structured fields for the section: skills -> { skills: string[], category?: string }; summary -> { summary: string }; personal -> { fullName, jobTitle, email, phone, location, linkedin, github, website }; experience/internships -> { jobTitle?, company?, location?, startDate?, endDate?, isCurrent?, employmentType?, bullets?: string[], addBullets?: string[], removeBullets?: string[] }; projects -> { title?, role?, link?, technologies?: string[], bullets?: string[], addBullets?: string[], removeBullets?: string[] }; education -> { institution?, degree?, fieldOfStudy?, startDate?, endDate?, details?, addDetails?: string[] }; customSections/publications/volunteer/leadership -> { id?, title?, content?, items?: string[], addItems?: string[], addBullets?: string[], removeBullets?: string[] }; sectionOrder -> { sectionOrder: string[] }; theme -> { headingColor?, primaryColor?, nameColor?, textColor?, headingFont?, fontFamily?, fontSize?, lineHeight?, sectionSpacing?, margin? }; template -> { templateId }"
          ),
        explanation: z.string().min(1).max(1500).describe("Clear explanation of what changes and why"),
      }),
      execute: async (args) => {
        const proposal = await createEditProposalTool({
          resumeId: context.resumeId,
          userId: context.userId,
          conversationId: context.conversationId,
          section: args.section,
          operation: args.operation,
          targetId: args.targetId,
          proposedData: args.proposedData,
          explanation: args.explanation,
        });
        context.onProposalCreated?.(proposal);
        return proposal;
      },
    }),

    get_pending_proposals: tool({
      description: "Retrieve pending edit proposals awaiting user approval for the current resume and user.",
      inputSchema: z.object({}),
      execute: async () => getPendingProposalsTool(context.resumeId, context.userId),
    }),

    decline_edit_proposal: tool({
      description:
        "Mark a pending edit proposal as declined without modifying the resume. Use only when the user explicitly asks to dismiss or decline a proposal.",
      inputSchema: z.object({
        proposalId: z.string().uuid(),
      }),
      execute: async ({ proposalId }) =>
        declineEditProposalTool({
          resumeId: context.resumeId,
          proposalId,
          userId: context.userId,
        }),
    }),

    apply_approved_edit: tool({
      description:
        "Backend-only approval action executed after the user explicitly clicks Accept & Apply. Direct AI calls during chat are blocked to protect resume integrity.",
      inputSchema: z.object({
        proposalId: z.string().uuid(),
      }),
      execute: async ({ proposalId }) => ({
        applied: false,
        blocked: true,
        proposalId,
        error: "DIRECT_AI_APPLY_FORBIDDEN",
        message:
          "Direct AI modification is blocked. Pending proposals can only be applied after the user explicitly clicks Accept & Apply.",
      }),
    }),

    generate_resume_pdf: tool({
      description: `Return the latest verified resume data and template metadata (${ALLOWED_TEMPLATE_IDS.slice(0, 6).join(", ")}...) for the @react-pdf/renderer PDF preview and export engine.`,
      inputSchema: z.object({}),
      execute: async () => generateResumePDFTool(context.resumeId, context.userId),
    }),

    undo_resume_edit: tool({
      description: "Restore a previous resume version snapshot from resume_versions.",
      inputSchema: z.object({
        versionId: z
          .string()
          .uuid()
          .optional()
          .describe("Optional specific versionId; omits to restore the prior version"),
      }),
      execute: async ({ versionId }) =>
        undoResumeEditTool({
          resumeId: context.resumeId,
          userId: context.userId,
          versionId,
        }),
    }),

    analyze_job_description: tool({
      description:
        "Analyze a job description against the user's existing resume to identify matched skills, missing keywords, and truthful tailoring opportunities.",
      inputSchema: z.object({
        jobDescription: z.string().min(30),
        targetRole: z.string().optional(),
      }),
      execute: async ({ jobDescription, targetRole }) =>
        analyzeJobDescriptionTool({
          resumeId: context.resumeId,
          userId: context.userId,
          jobDescription,
          targetRole,
        }),
    }),
    get_ats_score: tool({
      description:
        "Calculate the baseline ATS readiness score (0-100) using experience-level section weights across Contact, Summary, Education, Skills, Projects, Internship, Work, and Certificates WITHOUT requiring a job description.",
      inputSchema: z.object({
        experienceLevel: z
          .enum(["fresher", "entry", "experienced", "senior"])
          .optional()
          .describe("Optional level override if specified by the user; otherwise inferred automatically from the resume."),
      }),
      execute: async ({ experienceLevel }) =>
        getAtsScoreTool(context.resumeId, context.userId, experienceLevel),
    }),
    open_profile_link: tool({
      description:
        "Resolve and navigate to a particular LinkedIn or GitHub profile URL (from the user's resume or an explicit username, @handle, person name, or profile URL provided in chat). Never modifies the resume.",
      inputSchema: z.object({
        platform: z.enum(["linkedin", "github"]),
        target: z
          .string()
          .optional()
          .describe(
            "Optional specific profile URL, username, @handle, or user's name requested in chat. Leave empty/omitted when referring to the candidate's own profile saved on the resume."
          ),
      }),
      execute: async ({ platform, target }) =>
        resolveProfileLinkTool({
          resumeId: context.resumeId,
          userId: context.userId,
          platform,
          target,
        }),
    }),
    suggest_roles_and_openings: tool({
      description:
        "Analyze the user's uploaded or built resume to suggest the best-fitting job roles, matching skills, growth gaps, verified live public job openings located strictly in India (including India offices of US/global companies), and direct India job-board search links. Never includes US or other non-India job locations, and never modifies the resume.",
      inputSchema: z.object({
        preferredRole: z
          .string()
          .max(120)
          .optional()
          .describe("Optional specific target role requested by the user"),
        location: z
          .string()
          .max(120)
          .optional()
          .describe("Optional Indian city or 'India' (non-India locations are excluded)"),
        workMode: z
          .enum(["any", "remote", "onsite", "hybrid"])
          .optional()
          .describe("Optional work mode filter"),
      }),
      execute: async ({ preferredRole, location, workMode }) =>
        suggestRoleAndJobOpeningsTool({
          resumeId: context.resumeId,
          userId: context.userId,
          preferredRole,
          location,
          workMode,
        }),
    }),
    search_jobs: tool({
      description:
        "Search live job openings located STRICTLY in India (including Indian offices/roles of US-based and global companies). Rejects US or non-India locations. Use when the user asks for job listings for a role (e.g. 'show me Python developer jobs', 'jobs for data analyst in Hyderabad', 'openings for my role'). Requires BOTH role and an India city/location. If location was not given (and user did not say 'anywhere'), ask 'Which city should I search in?' before calling this tool. Use 'India' if user says 'anywhere'.",
      inputSchema: z.object({
        role: z.string().trim().min(1).max(120).describe("Job role or title to search for"),
        location: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe("Indian city or 'India' (use 'India' if user said 'anywhere'; do not search US/foreign cities)"),
        next_page_token: z
          .string()
          .optional()
          .describe("Optional token to fetch the next page of job results"),
      }),
      execute: async ({ role, location, next_page_token }) =>
        searchJobs(role, location, next_page_token),
    }),

    move_resume_content: tool({
      description:
        "Reorder, swap, or rearrange resume sections (before/after another section, swap two sections, move up/down, top/bottom, or explicit sectionOrder), move an entry/item from one section to another (e.g. internships <-> experience, projects -> experience, certifications -> achievements, customSections), or move a bullet point between items/sections. Stages pending proposals for explicit user approval without losing existing facts.",
      inputSchema: z.object({
        sourceSection: z
          .string()
          .min(1)
          .describe("Source section name or custom section title (e.g. projects, internships, experience, skills, volunteer, sectionOrder)"),
        sourceTargetId: z
          .string()
          .nullable()
          .optional()
          .describe("Optional item id, exp_1/proj_1, or role/project title when moving a specific entry or bullet"),
        destinationSection: z
          .string()
          .nullable()
          .optional()
          .describe("Destination section name or second section when swapping/reordering sections"),
        destinationTargetId: z
          .string()
          .nullable()
          .optional()
          .describe("Optional target entry id or title when moving a bullet under a specific existing item"),
        bulletText: z
          .string()
          .nullable()
          .optional()
          .describe("Exact bullet text (or distinctive substring) to move between items or sections"),
        relativePosition: z
          .enum(["before", "after", "top", "bottom", "swap", "up", "down"])
          .optional()
          .describe("When reordering an entire section: place sourceSection before/after/swap destinationSection, move up/down one slot, or place at top/bottom"),
        newSectionOrder: z
          .array(z.string())
          .optional()
          .describe("Optional explicit complete sectionOrder array when rearranging sections"),
        explanation: z
          .string()
          .optional()
          .describe("Human-readable summary of the move or rearrangement"),
      }),
      execute: async (args) => {
        const result = await moveResumeContentTool({
          resumeId: context.resumeId,
          userId: context.userId,
          conversationId: context.conversationId,
          sourceSection: args.sourceSection,
          sourceTargetId: args.sourceTargetId,
          destinationSection: args.destinationSection,
          destinationTargetId: args.destinationTargetId,
          bulletText: args.bulletText,
          relativePosition: args.relativePosition,
          newSectionOrder: args.newSectionOrder,
          explanation: args.explanation,
        });
        for (const p of result.proposals) {
          context.onProposalCreated?.(p);
        }
        return result;
      },
    }),

    manage_resume_section: tool({
      description:
        "Add an entire new section (built-in like Certifications, Achievements, Languages, Interests, Projects, Summary, Internships OR custom like Hackathons, Awards, Publications, Volunteer, Extracurricular), remove an entire existing section, or hide/show a section in the PDF. Always stages pending proposals for explicit user approval.",
      inputSchema: z.object({
        action: z.enum(["add", "remove", "hide", "show"]).describe("Section action to stage"),
        sectionName: z
          .string()
          .min(1)
          .max(80)
          .describe("Section name (e.g. Certifications, Achievements, Hackathons, Publications, Interests, Projects)"),
        title: z.string().max(80).optional().describe("Optional display title for a new custom section"),
        content: z.string().max(3000).optional().describe("Optional initial text content (for Summary, Interests, or custom sections)"),
        items: z.array(z.string()).optional().describe("Optional initial bullet points or items (never invent unprovided items)"),
        position: z.enum(["top", "bottom", "before", "after"]).optional().describe("Optional placement when adding a section"),
        anchorSection: z.string().optional().describe("Anchor section name when position is before or after"),
        explanation: z.string().optional().describe("Human-readable explanation of the section change"),
      }),
      execute: async (args) => {
        const result = await manageResumeSectionTool({
          resumeId: context.resumeId,
          userId: context.userId,
          conversationId: context.conversationId,
          action: args.action,
          sectionName: args.sectionName,
          title: args.title,
          content: args.content,
          items: args.items,
          position: args.position,
          anchorSection: args.anchorSection,
          explanation: args.explanation,
        });
        for (const p of result.proposals) {
          context.onProposalCreated?.(p);
        }
        return result;
      },
    }),
  };
}
