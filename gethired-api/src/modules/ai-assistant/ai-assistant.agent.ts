import { streamText, stepCountIs, type LanguageModel, type ModelMessage } from "ai";
import { env } from "@/config/env";
import { isInternshipEntry, type BuilderResumePayload } from "@/services/resume-snapshot";
import { AI_SYSTEM_INSTRUCTIONS, buildResumeContextSummary } from "./ai-assistant.instructions";
import { resolveAIProvider } from "./ai-assistant.provider";
import {
  ALLOWED_TEMPLATE_IDS,
  normalizeColorValue,
  normalizeSectionName,
  type StoredProposal,
  type SupportedSection,
} from "./ai-assistant.schemas";
import {
  analyzeJobDescriptionTool,
  createEditProposalTool,
  getAtsScoreTool,
  getResumeTool,
  manageResumeSectionTool,
  moveResumeContentTool,
  resolveProfileLinkTool,
  type ProfileNavigationAction,
  type ProfilePlatform,
  type ResolveProfileLinkResult,
} from "./ai-assistant.tool-executor";
import {
  suggestRoleAndJobOpeningsTool,
  type JobOpeningsSuggestionResult,
} from "./ai-assistant.job-openings";
import {
  INDIA_LOCATION_PATTERN,
  isJobLocationInIndia,
  NON_INDIA_LOCATION_PATTERN,
  searchJobs,
  validateIndiaRequestedLocation,
  type JobSearchResponse,
} from "@/modules/jobs/job-search.service";
import { buildVercelAiToolset } from "./ai-assistant.tools";

export interface StreamEvent {
  event:
    | "meta"
    | "text-delta"
    | "tool-call"
    | "tool-result"
    | "proposal"
    | "navigation"
    | "job-suggestions"
    | "job-search"
    | "done"
    | "error";
  data: unknown;
}

const cooledDownModels = new Map<string, number>();

function isModelInCooldown(modelName: string): boolean {
  const until = cooledDownModels.get(modelName);
  if (!until) return false;
  if (Date.now() >= until) {
    cooledDownModels.delete(modelName);
    return false;
  }
  return true;
}

function markModelCooldown(modelName: string, message: string): void {
  const retryMatch = message.match(/try again in\s+(\d+(?:\.\d+)?)\s*(ms|s)\b/i);
  if (retryMatch) {
    const rawVal = Number(retryMatch[1]);
    const ms = retryMatch[2].toLowerCase() === "ms" ? rawVal : rawVal * 1000;
    cooledDownModels.set(modelName, Date.now() + Math.min(30_000, Math.max(2_000, Math.ceil(ms) + 1_000)));
    return;
  }
  const isPermanentOrDailyQuota = /no longer available|daily|credit|billing|RESOURCE_EXHAUSTED/i.test(message);
  const durationMs = isPermanentOrDailyQuota ? 10 * 60_000 : 20_000;
  cooledDownModels.set(modelName, Date.now() + durationMs);
}

function strengthenBullets(lines: string[]): string[] {
  const replacements: Array<[RegExp, string]> = [
    [/\bwas responsible for\b/gi, "Spearheaded"],
    [/\bworked on\b/gi, "Engineered"],
    [/\bhelped with\b/gi, "Collaborated on"],
    [/\bassisted in\b/gi, "Supported"],
    [/\bhandled\b/gi, "Orchestrated"],
    [/\bworked with\b/gi, "Leveraged"],
  ];
  return lines.map((line) => {
    let next = line.trim();
    for (const [pattern, rep] of replacements) {
      next = next.replace(pattern, rep);
    }
    if (!/^(Engineered|Built|Designed|Architected|Spearheaded|Implemented|Developed|Led|Optimized|Collaborated)/i.test(next)) {
      next = `Built and refined: ${next.charAt(0).toLowerCase()}${next.slice(1)}`;
    }
    return next;
  });
}

const NAVIGATION_FILLER_WORDS = new Set([
  "a",
  "an",
  "the",
  "my",
  "me",
  "mine",
  "this",
  "that",
  "these",
  "those",
  "particular",
  "specific",
  "user",
  "users",
  "candidate",
  "profile",
  "profiles",
  "account",
  "accounts",
  "page",
  "link",
  "url",
  "same",
  "his",
  "her",
  "their",
  "your",
  "our",
  "of",
  "for",
  "to",
  "at",
  "on",
  "in",
  "take",
  "go",
  "open",
  "visit",
  "navigate",
  "launch",
  "redirect",
  "show",
  "please",
  "linkedin",
  "linked",
  "github",
  "git",
  "hub",
]);

function extractTargetForPlatform(message: string, platform: ProfilePlatform): string | undefined {
  const urlMatch =
    platform === "linkedin"
      ? message.match(/https?:\/\/(?:[\w-]+\.)*linkedin\.com\/[^\s<>"')]+|(?:www\.)?linkedin\.com\/[^\s<>"')]+/i)
      : message.match(/https?:\/\/(?:[\w-]+\.)*github\.com\/[^\s<>"')]+|(?:www\.|gist\.)?github\.com\/[^\s<>"')]+/i);
  if (urlMatch?.[0]) return urlMatch[0];

  const handleMatch = message.match(/@([a-z0-9][a-z0-9._-]{0,100})/i);
  if (handleMatch?.[0]) return handleMatch[0];

  const platformRegex = platform === "linkedin" ? "linked\\s*in" : "git\\s*hub";
  const possessiveRe = new RegExp(`(?:^|\\b(?:to|for|of|open|visit)\\s+)([A-Za-z0-9._-]+(?:\\s+[A-Za-z0-9._-]+){0,2}?)(?:'s|s')\\s+${platformRegex}`, "i");
  const ofForRe = new RegExp(`${platformRegex}(?:\\s+(?:profile|account|page|link|url))?\\s+(?:of|for|user)\\s+(?:user\\s+)?([A-Za-z0-9._-]+(?:\\s+[A-Za-z0-9._-]+){0,2})`, "i");
  const prefixRe = new RegExp(`(?:take me to|go to|open|visit|navigate to|launch|show me)\\s+(?:the\\s+|that\\s+)?([A-Za-z0-9._-]+(?:\\s+[A-Za-z0-9._-]+){0,2}?)\\s+${platformRegex}`, "i");

  const rawCandidate =
    message.match(possessiveRe)?.[1] ||
    message.match(ofForRe)?.[1] ||
    message.match(prefixRe)?.[1];

  if (!rawCandidate) return undefined;
  const remainingTokens = rawCandidate
    .split(/\s+/)
    .map((tok) => tok.replace(/(?:'s|s')$/i, "").replace(/[,.;!?]+$/, "").trim())
    .filter((tok) => tok.length > 0 && !NAVIGATION_FILLER_WORDS.has(tok.toLowerCase()));

  if (remainingTokens.length === 0) return undefined;
  return remainingTokens.join(" ");
}

export async function runDeterministicAssistantFallback(input: {
  resumeId: string;
  userId: string;
  conversationId: string;
  priorMessages?: ModelMessage[];
  message: string;
  jobDescription?: string;
  onEvent: (ev: StreamEvent) => void;
}): Promise<{
  text: string;
  proposals: StoredProposal[];
  actions: ProfileNavigationAction[];
  jobSuggestions: JobOpeningsSuggestionResult | null;
  jobSearch: JobSearchResponse | null;
}> {
  const { resumeId, userId, conversationId, message, jobDescription, onEvent } = input;
  const lower = message.toLowerCase();
  const { resume } = await getResumeTool(resumeId, userId);
  const createdProposals: StoredProposal[] = [];
  const navigationActions: ProfileNavigationAction[] = [];
  let jobSuggestions: JobOpeningsSuggestionResult | null = null;
  let jobSearch: JobSearchResponse | null = null;

  const emitProposal = async (
    section: SupportedSection,
    operation: "add" | "update" | "remove" | "replace",
    proposedData: Record<string, unknown>,
    explanation: string,
    targetId?: string | null
  ) => {
    const proposal = await createEditProposalTool({
      resumeId,
      userId,
      conversationId,
      section,
      operation,
      targetId,
      proposedData,
      explanation,
    });
    createdProposals.push(proposal);
    onEvent({ event: "tool-call", data: { toolName: "create_edit_proposal", input: { section, operation, targetId } } });
    onEvent({ event: "tool-result", data: { toolName: "create_edit_proposal", output: proposal } });
    onEvent({ event: "proposal", data: proposal });
    return proposal;
  };

  let reply = "";

  // 0. Simple greetings, farewells, and polite acknowledgements from Rimo
  const socialReply = !(jobDescription && jobDescription.trim().length >= 30)
    ? getGreetingOrFarewellReply(message)
    : null;
  if (socialReply) {
    reply = socialReply;
  }
  // 1. Job description tailoring
  else if (jobDescription && jobDescription.trim().length >= 30) {
    const analysis = await analyzeJobDescriptionTool({
      resumeId,
      userId,
      jobDescription,
    });
    onEvent({ event: "tool-call", data: { toolName: "analyze_job_description", input: { length: jobDescription.length } } });
    onEvent({ event: "tool-result", data: { toolName: "analyze_job_description", output: analysis } });

    const matchedText = analysis.matchedKeywords.slice(0, 5).join(", ");
    const currentSummary = resume.summary || "";
    const tailoredSummary = currentSummary
      ? `${currentSummary.replace(/\.$/, "")}. Proven alignment with ${matchedText || "core engineering requirements"}.`
      : `Software Engineer with verified experience across ${matchedText || resume.skills.flatMap((g) => g.skills).slice(0, 5).join(", ")}.`;

    await emitProposal(
      "summary",
      "update",
      { summary: tailoredSummary },
      "Aligned your professional summary to emphasize keywords already verified in your existing resume that match the target job description."
    );

    const missingNote =
      analysis.missingKeywords.length > 0
        ? `\n\n**Missing JD keywords (not auto-added to keep your facts accurate):** ${analysis.missingKeywords.slice(0, 8).join(", ")}. If you genuinely have hands-on experience with any of these, you can add them manually.`
        : "";

    reply =
      `I analyzed the job description against your existing resume (**${analysis.matchScore}% keyword match**).\n` +
      `- **Matched strengths:** ${matchedText || "General engineering background"}\n` +
      `- I have staged a **Professional Summary** update highlighting those verified skills. Review the preview card below and click **Accept & Apply** when ready.${missingNote}`;
  }
  // 1b. Baseline ATS readiness score (no job description required)
  else if (
    /(ats\s*score|resume\s*score|score\s*(?:of|for)\s*(?:my|the|this)?\s*(?:present|current|basic)?\s*resume|(?:present|current|basic|overall)\s*ats|check\s*(?:my\s*)?ats(?:\s*score)?|what\s+is\s+(?:my|the)\s*ats)/i.test(
      lower
    )
  ) {
    const requestedLevel = /\bsenior\b/i.test(lower)
      ? "senior"
      : /\bexperienced\b/i.test(lower)
        ? "experienced"
        : /\bfresher\b/i.test(lower)
          ? "fresher"
          : /\bentry\b/i.test(lower)
            ? "entry"
            : undefined;
    onEvent({ event: "tool-call", data: { toolName: "get_ats_score", args: { experienceLevel: requestedLevel } } });
    const ats = await getAtsScoreTool(resume.id, userId, requestedLevel);
    onEvent({ event: "tool-result", data: { toolName: "get_ats_score", output: ats } });

    const breakdownLines = ats.breakdown
      .map((item) => `- **${item.category}:** ${item.detail}`)
      .join("\n");
    const strengthLines = ats.strengths.length > 0
      ? `\n\n**Strengths**\n${ats.strengths.map((s) => `- ${s}`).join("\n")}`
      : "";
    const improvementLines = ats.improvements.length > 0
      ? `\n\n**How to Improve**\n${ats.improvements.map((s) => `- ${s}`).join("\n")}`
      : "";

    reply =
      `**Baseline ATS Score: ${ats.score}/${ats.maxScore}** (${ats.grade} · Level: **${ats.experienceLevel}**)\n\n` +
      `**Section Breakdown**\n${breakdownLines}` +
      strengthLines +
      improvementLines +
      `\n\n*Tip: Ask me to fix any of these improvements, or paste a job description later if you want a job-specific keyword match.*`;
  }
  // 1c. Navigate / open LinkedIn or GitHub profile
  else if (
    /(linked\s*in|git\s*hub)/i.test(lower) &&
    /(take\s+me\s+to|go\s+to|open|visit|navigate\s+to|launch|redirect|show\s+me)/i.test(lower) &&
    !/\b(add|edit|change|update|remove|delete|replace|set)\b.*\b(on my resume|to my resume|in personal|in header|url on resume|link on resume)\b/i.test(
      lower
    )
  ) {
    const platforms: ProfilePlatform[] = [];
    if (/linked\s*in/i.test(message)) platforms.push("linkedin");
    if (/git\s*hub/i.test(message)) platforms.push("github");

    const foundLines: string[] = [];
    const missingLines: string[] = [];

    for (const platform of platforms) {
      const target = extractTargetForPlatform(message, platform);
      onEvent({ event: "tool-call", data: { toolName: "open_profile_link", input: { platform, target } } });
      const result = await resolveProfileLinkTool({ resumeId: resume.id, userId, platform, target });
      onEvent({ event: "tool-result", data: { toolName: "open_profile_link", output: result } });

      if (result.found && result.url) {
        const action: ProfileNavigationAction = {
          type: "open_url",
          platform: result.platform,
          url: result.url,
          label: result.label,
          source: result.source === "missing" ? "query" : result.source,
        };
        if (!navigationActions.some((a) => a.url === action.url)) {
          navigationActions.push(action);
        }
        onEvent({ event: "navigation", data: action });
        foundLines.push(`- [${result.label}](${result.url}) (\`${result.url}\`)`);
      } else {
        missingLines.push(
          `- ${result.reason || `No ${platform === "linkedin" ? "LinkedIn" : "GitHub"} profile URL is available.`} Share your username or full profile URL and I can open it or stage adding it to your resume.`
        );
      }
    }

    if (foundLines.length > 0) {
      reply = `Taking you to the requested profile${foundLines.length > 1 ? "s" : ""}:\n${foundLines.join("\n")}`;
      if (missingLines.length > 0) {
        reply += `\n\n${missingLines.join("\n")}`;
      }
    } else {
      reply = missingLines.join("\n");
    }
  }
  // 1d. Live job search via SerpApi Google Jobs (offline test fallback)
  else if (
    (
      /(show\s+(?:me\s+)?.*?\bjobs?\b|jobs?\s+(?:for|in)\b|openings?\s+(?:for|in)\b|search\s+jobs)/i.test(lower) ||
      (() => {
        const lastAssistant = [...(input.priorMessages || [])]
          .reverse()
          .find((m) => m.role === "assistant" && typeof m.content === "string")?.content;
        return (
          typeof lastAssistant === "string" &&
          /which city should i search in/i.test(lastAssistant) &&
          !/\b(hi|hello|hey|bye|ats|score|summary|skill|project|experience|education|move|reorder|add|remove|template|color|font|linkedin|github|suggest|which|what)\b/i.test(
            lower
          ) &&
          message.trim().split(/\s+/).length <= 5
        );
      })()
    ) &&
    !/\b(which|what|suggest)\b.*\broles?\b/i.test(lower) &&
    !/\buploaded\s+resume\b/i.test(lower)
  ) {
    const extractRoleFromText = (text: string): string => {
      const t = text.trim();
      const tLower = t.toLowerCase();
      const roleFromFor = t.match(/\b(?:jobs?|openings?)\s+for\s+([A-Za-z0-9.+/#&\s-]{2,60}?)(?=\s+\b(?:in|at|near|anywhere)\b|\s*$|[.?!])/i)?.[1]?.trim();
      const roleFromPrefix = t.match(/\bshow\s+(?:me\s+)?([A-Za-z0-9.+/#&\s-]{2,60}?)\s+(?:jobs?|openings?)\b/i)?.[1]?.trim();
      const wantsResumeRole = /\b(my\s+role|my\s+resume|matching\s+my\s+resume)\b/i.test(tLower);
      return (
        (wantsResumeRole ? resume.personal.jobTitle : "") ||
        (roleFromFor && !/\bmy\s+role\b/i.test(roleFromFor) ? roleFromFor : "") ||
        (roleFromPrefix && !/\b(any|some|live|the)\b/i.test(roleFromPrefix) ? roleFromPrefix : "") ||
        ""
      ).trim();
    };

    const lastAssistantText =
      [...(input.priorMessages || [])]
        .reverse()
        .find((m) => m.role === "assistant" && typeof m.content === "string")?.content || "";
    const isAnsweringCityPrompt =
      typeof lastAssistantText === "string" && /which city should i search in/i.test(lastAssistantText);

    const locMatch = message.match(/\b(?:in|at|near|across)\s+(?:the\s+)?([A-Za-z][A-Za-z.\s,]{1,40}?)(?=\s*$|[.?!])/i);
    const hasAnywhere = /\banywhere\b/i.test(lower);
    const explicitForeignRequest =
      (NON_INDIA_LOCATION_PATTERN.test(message) || /\b(u\.?s\.?a?)\b/i.test(message)) &&
      !INDIA_LOCATION_PATTERN.test(message) &&
      !/\b(?:us|foreign|global|american)[-\s]*based\s+compan/i.test(lower);
    const location = hasAnywhere
      ? "India"
      : locMatch?.[1]?.trim() ||
        (explicitForeignRequest
          ? message.match(/\b(united\s*states|u\.?s\.?a?|new\s*york|san\s*francisco|seattle|austin|london|uk|berlin|germany|canada|toronto|singapore|dubai|australia)\b/i)?.[1] ||
            "USA"
          : isAnsweringCityPrompt && /^[a-z][a-z.\s,]{1,40}$/i.test(message.trim())
            ? message.trim()
            : "");

    let role = extractRoleFromText(message);
    if (!role && explicitForeignRequest) {
      role = resume.personal.jobTitle || "Software Engineer";
    }
    if (!role && isAnsweringCityPrompt) {
      const priorUserMsgs = [...(input.priorMessages || [])].reverse().filter((m) => m.role === "user");
      for (const pm of priorUserMsgs) {
        if (typeof pm.content === "string") {
          const prevRole = extractRoleFromText(pm.content);
          if (prevRole) {
            role = prevRole;
            break;
          }
        }
      }
    }

    if (!role) {
      reply = "Which role would you like me to search job openings for?";
    } else if (!location) {
      reply = "Which city should I search in?";
    } else {
      onEvent({
        event: "tool-call",
        data: { toolName: "search_jobs", input: { role, location } },
      });
      const res = await searchJobs(role, location);
      jobSearch = res;
      onEvent({
        event: "tool-result",
        data: { toolName: "search_jobs", output: res },
      });
      onEvent({ event: "job-search", data: res });

      if (res.jobs.length > 0) {
        const lines = res.jobs
          .map(
            (j, idx) =>
              `${idx + 1}. **${j.title}** — ${j.company_name} (${j.location}${j.posted_at ? ` · ${j.posted_at}` : ""}) — [Apply](${j.apply_link})`
          )
          .join("\n");
        const portalLines =
          res.portal_links && res.portal_links.length > 0
            ? `\n\n**Live Postings on LinkedIn & Job Portals**\n` +
              res.portal_links.map((p) => `- [${p.label}](${p.url})`).join("\n")
            : "";
        reply = `Here are job openings for **${res.role}** in **${res.location}**:\n\n${lines}${portalLines}`;
      } else {
        const portalLines =
          res.portal_links && res.portal_links.length > 0
            ? `\n\n**Search Live Postings Directly**\n` +
              res.portal_links.map((p) => `- [${p.label}](${p.url})`).join("\n")
            : "";
        reply = `${res.message}${portalLines}`;
      }
    }
  }
  // 1e. Role suggestions & job openings from uploaded/current resume
  else if (
    /(job\s*openings?|open\s*positions?|vacanc|hiring|suggest\s*(?:me\s+)?(?:the\s+)?(?:best\s+)?roles?|which\s+role|what\s+role|roles?\s+(?:fit|match|suit|for|based\s+on)|find\s+jobs|show\s+(?:me\s+)?(?:the\s+)?(?:matching\s+|best\s+)?jobs?|job\s+suggestions?|jobs?\s+(?:for|matching|based\s+on)\s+(?:my\s+|the\s+)?(?:uploaded\s+)?resume)/i.test(
      lower
    )
  ) {
    const locMatch = message.match(/\b(?:in|near|at)\s+([A-Za-z][A-Za-z\s,]{2,35}?)(?=\s+(?:for|remote|onsite|hybrid|$|[.?]))/i);
    const location = locMatch?.[1]?.trim();
    const workMode = /\bremote\b/i.test(lower)
      ? "remote"
      : /\bhybrid\b/i.test(lower)
        ? "hybrid"
        : /\bonsite|on-site\b/i.test(lower)
          ? "onsite"
          : "any";
    onEvent({
      event: "tool-call",
      data: { toolName: "suggest_roles_and_openings", input: { location, workMode } },
    });
    const sug = await suggestRoleAndJobOpeningsTool({
      resumeId: resume.id,
      userId,
      location,
      workMode,
    });
    jobSuggestions = sug;
    onEvent({
      event: "tool-result",
      data: { toolName: "suggest_roles_and_openings", output: sug },
    });
    onEvent({ event: "job-suggestions", data: sug });

    const roleLines = sug.suggestedRoles
      .map(
        (r, i) =>
          `${i + 1}. **${r.roleTitle}** (**${r.matchScore}% match**)\n` +
          `   - *Matched skills:* ${r.matchedSkills.length ? r.matchedSkills.join(", ") : "Profile headline & experience"}\n` +
          `   - *Why it fits:* ${r.reason}`
      )
      .join("\n");

    const openingLines =
      sug.liveOpenings.length > 0
        ? `\n\n**Verified Live Job Openings**\n` +
          sug.liveOpenings
            .map(
              (op) =>
                `- [**${op.title}** — ${op.company}](${op.url}) (${op.location}${op.salary ? ` · ${op.salary}` : ""} · via ${op.source})`
            )
            .join("\n")
        : "";

    const portalLines =
      sug.portalSearchLinks.length > 0
        ? `\n\n**Direct Job Board Searches (${sug.detectedLocation})**\n` +
          sug.portalSearchLinks
            .slice(0, 6)
            .map((p) => `- [${p.label}](${p.url})`)
            .join("\n")
        : "";

    reply =
      `Based on your ${sug.resumeSource === "uploaded" && sug.uploadedFileName ? `uploaded resume (**${sug.uploadedFileName}**)` : "resume"} (**${sug.experienceLevel}** level · ${sug.detectedLocation}), here are the best-matching roles and job openings:\n\n` +
      roleLines +
      openingLines +
      portalLines +
      `\n\nAsk me if you'd like to tailor your resume for any of these roles.`;
  }
  // 2. Template change
  else if (lower.includes("template") && (lower.includes("change") || lower.includes("switch") || lower.includes("use"))) {
    const matchedTemplate = ALLOWED_TEMPLATE_IDS.find((t) => lower.includes(t) || lower.includes(t.replace(/-/g, " ")));
    const targetTemplate = matchedTemplate || (lower.includes("ats") ? "jakes-resume" : "rezi-compact");
    await emitProposal(
      "template",
      "update",
      { templateId: targetTemplate },
      `Prepared template switch from "${resume.templateId}" to "${targetTemplate}" while preserving all existing resume content.`
    );
    reply = `I staged a template change to **${targetTemplate}**. Your resume content remains untouched; click **Accept & Apply** to update the preview and PDF.`;
  }
  // 2b. Theme styling (heading color, accent color, body/heading fonts) independent of template
  else if (
    /(color|colour|font|typography|heading|accent|font size|spacing|margin)/i.test(lower) &&
    /(change|set|make|use|update|switch|apply)/i.test(lower) &&
    !/template/i.test(lower)
  ) {
    const patch: Record<string, unknown> = {};
    const hexMatch = message.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/i);
    const colorNames = [
      "dark blue", "sky blue", "royal blue", "dark green", "forest green",
      "navy", "blue", "indigo", "purple", "violet", "crimson", "burgundy",
      "maroon", "rose", "pink", "red", "emerald", "green", "teal", "cyan",
      "orange", "amber", "gold", "brown", "black", "charcoal", "slate", "gray", "grey", "sky",
    ];
    const matchedColorName = colorNames.find((c) => new RegExp(`\\b${c}\\b`, "i").test(lower));
    if (hexMatch || matchedColorName) {
      const resolvedHex = normalizeColorValue(hexMatch ? hexMatch[0] : matchedColorName!);
      if (lower.includes("name")) {
        patch.nameColor = resolvedHex;
      } else if (lower.includes("text color") || lower.includes("body color")) {
        patch.textColor = resolvedHex;
      } else if (lower.includes("heading") || lower.includes("header") || lower.includes("title")) {
        patch.headingColor = resolvedHex;
        if (lower.includes("accent") || lower.includes("border") || lower.includes("bullet")) {
          patch.primaryColor = resolvedHex;
        }
      } else {
        patch.primaryColor = resolvedHex;
        patch.headingColor = resolvedHex;
      }
    }

    const fontMap: Array<[RegExp, string]> = [
      [/\btimes(?:\s+new\s+roman)?\b/i, "Times New Roman"],
      [/\bgeorgia\b/i, "Georgia"],
      [/\bgaramond\b/i, "Garamond"],
      [/\bserif\b(?!.*sans)/i, "Times New Roman"],
      [/\bcourier(?:\s+new)?\b|\bmono(?:space)?\b/i, "Courier"],
      [/\bhelvetica\b/i, "Helvetica"],
      [/\binter\b/i, "Inter"],
      [/\bsans(?:-|\s)?serif\b|\bplus\s+jakarta/i, "Plus Jakarta Sans"],
    ];
    const matchedFont = fontMap.find(([re]) => re.test(message))?.[1];
    if (matchedFont) {
      if (lower.includes("heading font") || lower.includes("header font") || (lower.includes("heading") && lower.includes("font"))) {
        patch.headingFont = matchedFont;
      } else {
        patch.fontFamily = matchedFont;
      }
    }

    if (Object.keys(patch).length === 0) {
      reply =
        "Please specify which color or font you'd like to use (for example: heading color navy/emerald/#1e3a8a, or font Times New Roman/Courier/Plus Jakarta Sans).";
    } else {
      await emitProposal(
        "theme",
        "update",
        patch,
        `Updated independent theme styling (${Object.entries(patch).map(([k, v]) => `${k}: ${String(v)}`).join(", ")}) while keeping template "${resume.templateId}" unchanged.`
      );
      reply = `I staged updating your resume theme styling (**${Object.values(patch).join(", ")}**) without changing your **${resume.templateId}** template. Click **Accept & Apply** to preview the updated PDF.`;
    }
  }
  // 2c. Move content between sections, swap/rearrange sections, or reorder sections (offline fallback)
  else if (
    /\b(move|reorder|re-?order|rearrange|re-?arrange|swap|interchange|exchange|flip|trade|switch|shift|transfer|put|place|bring|push|organize|reorganize|drag|relocate)\b/i.test(
      lower
    ) &&
    !/\b(template|color|colour|font|linked\s*in|git\s*hub|job\s*openings?|job\s*search|openings)\b/i.test(lower) &&
    (
      /\b(sections?|above|before|below|under|after|top|bottom|first|last|end|up|down|higher|lower|from\b.*\bto)\b/i.test(
        lower
      ) ||
      /\b(?:swap|interchange|exchange|flip|trade|switch|rearrange|re-?arrange|reorder|re-?order|organize|reorganize)\b/i.test(
        lower
      ) ||
      /\bto\s+(?:my\s+)?(work\s*experience|experience|internships?|projects?|education|skills|summary|certifications?|achievements?|publications?|volunteer|leadership|interests?|references?)\b/i.test(
        lower
      )
    )
  ) {
    const cleanSectionToken = (raw: string) =>
      raw
        .replace(/^(?:the|my|this|that)\s+/i, "")
        .replace(/\s+sections?$/i, "")
        .trim();

    const extractSectionNamesInMessage = (): Array<{ key: string; index: number }> => {
      const patterns: Array<[RegExp, string]> = [
        [/\bwork\s+experience\b|\bprofessional\s+experience\b|\bexperience\b/i, "experience"],
        [/\binternships?\b/i, "internships"],
        [/\bprojects?\b/i, "projects"],
        [/\beducation\b/i, "education"],
        [/\bskills?\b/i, "skills"],
        [/\bsummary\b|\bprofile\b/i, "summary"],
        [/\bcertifications?\b/i, "certifications"],
        [/\bachievements?\b|\bawards?\b/i, "achievements"],
        [/\blanguages?\b/i, "languages"],
        [/\binterests?\b|\bhobbies\b/i, "interests"],
        [/\breferences?\b/i, "references"],
        [/\bpublications?\b/i, "publications"],
        [/\bvolunteer(?:ing)?\b/i, "volunteer"],
        [/\bleadership\b/i, "leadership"],
      ];
      const hits: Array<{ key: string; index: number }> = [];
      for (const cs of resume.customSections) {
        const idx = lower.indexOf(cs.title.toLowerCase());
        if (idx >= 0) hits.push({ key: cs.id, index: idx });
      }
      for (const [re, key] of patterns) {
        const m = message.match(re);
        if (m && m.index !== undefined && !hits.some((h) => h.key === key)) {
          hits.push({ key, index: m.index });
        }
      }
      return hits.sort((a, b) => a.index - b.index);
    };

    const secHits = extractSectionNamesInMessage();
    const isSwapIntent = /\b(swap|interchange|exchange|flip|trade|switch)\b/i.test(lower);
    const isRearrangeIntent = /\b(rearrange|re-?arrange|reorder|re-?order|organize|reorganize)\b/i.test(lower);

    const bulletQuotedMatch = message.match(
      /(?:move|transfer|shift)\s+(?:the\s+)?(?:bullet|point|line|item)?\s*["']([^"'\n]+)["']\s+from\s+(.+?)\s+(?:to|into|under)\s+(.+)$/i
    );
    const swapRegexMatch = message.match(
      /(?:swap|interchange|exchange|flip|trade|switch)\s+(?:the\s+|positions?\s+of\s+)?(?:sections?\s+)?([A-Za-z0-9 &_-]{2,40}?)\s+(?:and|with|&)\s+(?:the\s+)?([A-Za-z0-9 &_-]{2,40}?)(?:\s+sections?)?[.!?]*$/i
    );
    const reorderUpDownMatch = message.match(
      /(?:move|shift|bring|push|put)\s+(?:the\s+)?([A-Za-z0-9 &_-]{2,40}?)\s+(?:section\s+)?(up|down|higher|lower)(?:\s+section)?[.!?]*$/i
    );
    const reorderBeforeAfterMatch = message.match(
      /(?:move|put|place|shift|bring|push)\s+(?:the\s+)?([A-Za-z0-9 &_-]{2,40}?)\s+(?:section\s+)?(above|before|below|under|after)\s+(?:the\s+)?([A-Za-z0-9 &_-]{2,40}?)(?:\s+section)?[.!?]*$/i
    );
    const reorderEdgeMatch =
      message.match(
        /(?:move|put|place|shift|bring|push)\s+(?:the\s+)?([A-Za-z0-9 &_-]{2,40}?)\s+(?:section\s+)?(?:to|at)\s+(?:the\s+)?(top|bottom|first|last|end)\b/i
      ) ||
      message.match(
        /(?:move|put|place|bring|push)\s+(?:the\s+)?([A-Za-z0-9 &_-]{2,40}?)\s+(?:section\s+)?(first|last)[.!?]*$/i
      );
    const fromToMatch = message.match(
      /(?:move|transfer|shift)\s+(?:the\s+|my\s+)?(.+?)\s+from\s+(?:the\s+|my\s+)?([A-Za-z0-9 &_-]{2,40}?)\s+(?:section\s+)?(?:to|into|under)\s+(?:the\s+|my\s+)?(.+)$/i
    );

    let moveResult: Awaited<ReturnType<typeof moveResumeContentTool>> | null = null;

    if (bulletQuotedMatch) {
      const bulletText = bulletQuotedMatch[1].trim();
      const rawSrc = cleanSectionToken(bulletQuotedMatch[2]);
      const rawDst = cleanSectionToken(bulletQuotedMatch[3]);
      onEvent({
        event: "tool-call",
        data: { toolName: "move_resume_content", input: { sourceSection: rawSrc, destinationSection: rawDst, bulletText } },
      });
      moveResult = await moveResumeContentTool({
        resumeId: resume.id,
        userId,
        conversationId,
        sourceSection: rawSrc,
        destinationSection: rawDst,
        bulletText,
      });
    } else if (isSwapIntent && (secHits.length >= 2 || swapRegexMatch)) {
      const srcSec = secHits.length >= 2 ? secHits[0].key : cleanSectionToken(swapRegexMatch![1]);
      const dstSec = secHits.length >= 2 ? secHits[1].key : cleanSectionToken(swapRegexMatch![2]);
      onEvent({
        event: "tool-call",
        data: {
          toolName: "move_resume_content",
          input: { sourceSection: srcSec, destinationSection: dstSec, relativePosition: "swap" },
        },
      });
      moveResult = await moveResumeContentTool({
        resumeId: resume.id,
        userId,
        conversationId,
        sourceSection: srcSec,
        destinationSection: dstSec,
        relativePosition: "swap",
      });
    } else if (isRearrangeIntent && secHits.length >= 2 && !/\b(above|before|below|after|under)\b/i.test(lower)) {
      const explicitOrder = secHits.map((h) => h.key);
      onEvent({
        event: "tool-call",
        data: {
          toolName: "move_resume_content",
          input: { sourceSection: "sectionOrder", newSectionOrder: explicitOrder },
        },
      });
      moveResult = await moveResumeContentTool({
        resumeId: resume.id,
        userId,
        conversationId,
        sourceSection: "sectionOrder",
        newSectionOrder: explicitOrder,
      });
    } else if (reorderUpDownMatch) {
      const srcSec = cleanSectionToken(reorderUpDownMatch[1]);
      const dirWord = reorderUpDownMatch[2].toLowerCase();
      const relativePosition = dirWord === "up" || dirWord === "higher" ? "up" : "down";
      onEvent({
        event: "tool-call",
        data: { toolName: "move_resume_content", input: { sourceSection: srcSec, relativePosition } },
      });
      moveResult = await moveResumeContentTool({
        resumeId: resume.id,
        userId,
        conversationId,
        sourceSection: srcSec,
        relativePosition,
      });
    } else if (reorderBeforeAfterMatch) {
      const srcSec = cleanSectionToken(reorderBeforeAfterMatch[1]);
      const dirWord = reorderBeforeAfterMatch[2].toLowerCase();
      const dstSec = cleanSectionToken(reorderBeforeAfterMatch[3]);
      const relativePosition = dirWord === "above" || dirWord === "before" ? "before" : "after";
      onEvent({
        event: "tool-call",
        data: { toolName: "move_resume_content", input: { sourceSection: srcSec, destinationSection: dstSec, relativePosition } },
      });
      moveResult = await moveResumeContentTool({
        resumeId: resume.id,
        userId,
        conversationId,
        sourceSection: srcSec,
        destinationSection: dstSec,
        relativePosition,
      });
    } else if (reorderEdgeMatch) {
      const srcSec = cleanSectionToken(reorderEdgeMatch[1]);
      const posWord = reorderEdgeMatch[2].toLowerCase();
      const relativePosition = posWord === "top" || posWord === "first" ? "top" : "bottom";
      onEvent({
        event: "tool-call",
        data: { toolName: "move_resume_content", input: { sourceSection: srcSec, relativePosition } },
      });
      moveResult = await moveResumeContentTool({
        resumeId: resume.id,
        userId,
        conversationId,
        sourceSection: srcSec,
        relativePosition,
      });
    } else if (fromToMatch) {
      const itemHint = fromToMatch[1].trim();
      const rawSrc = cleanSectionToken(fromToMatch[2]);
      const rawDst = cleanSectionToken(fromToMatch[3]);
      onEvent({
        event: "tool-call",
        data: {
          toolName: "move_resume_content",
          input: { sourceSection: rawSrc, sourceTargetId: itemHint, destinationSection: rawDst },
        },
      });
      moveResult = await moveResumeContentTool({
        resumeId: resume.id,
        userId,
        conversationId,
        sourceSection: rawSrc,
        sourceTargetId: itemHint,
        destinationSection: rawDst,
      });
    } else {
      if (secHits.length >= 2) {
        const srcSec = secHits[0].key;
        const dstSec = secHits[secHits.length - 1].key;
        const isPosMove = /\b(above|before|below|after)\b/i.test(lower);
        const relativePosition = isPosMove
          ? /\b(above|before)\b/i.test(lower)
            ? "before"
            : "after"
          : undefined;
        onEvent({
          event: "tool-call",
          data: { toolName: "move_resume_content", input: { sourceSection: srcSec, destinationSection: dstSec, relativePosition } },
        });
        moveResult = await moveResumeContentTool({
          resumeId: resume.id,
          userId,
          conversationId,
          sourceSection: srcSec,
          destinationSection: dstSec,
          relativePosition,
        });
      }
    }

    if (moveResult) {
      onEvent({ event: "tool-result", data: { toolName: "move_resume_content", output: moveResult } });
      for (const prop of moveResult.proposals) {
        createdProposals.push(prop);
        onEvent({ event: "proposal", data: prop });
      }
      reply = moveResult.moved
        ? `I staged the update for you (**${moveResult.summary}**). Click **Accept All** (or **Accept & Apply** on each card) to update your resume and regenerate the PDF.`
        : moveResult.summary;
    } else {
      reply =
        "Please specify which sections or items you want to rearrange or move (for example: *Swap Projects and Work Experience*, *Rearrange sections: Summary, Skills, Projects, Experience*, *Move Projects above Work Experience*, or *Move my Software Intern role from Internships to Work Experience*).";
    }
  }
  // 2d. Add bullet point or detail under an existing section item (offline fallback)
  else if (
    /\b(add|append|insert|include)\b/i.test(lower) &&
    (/\b(bullet|sub-?bullet|sub-?point|point|detail|accomplishment|note)\b.*\b(under|to|in|into|for)\b/i.test(lower) ||
      /\bunder\s+(?:my\s+|the\s+)?(?:[\w\s-]{2,40}?\b)?(?:experience|internship|project|education|role|position|company|volunteer|leadership|publication)/i.test(
        lower
      ))
  ) {
    const quotedBullet = message.match(/["']([^"'\n]{4,300})["']/)?.[1]?.trim();
    const colonBullet = message.match(/:\s*(.+)$/)?.[1]?.trim();
    const rawBulletText =
      quotedBullet ||
      colonBullet ||
      message
        .replace(/^.*?\b(?:add|append|insert|include)\b\s+(?:a\s+|an\s+|new\s+)?(?:(?:bullet(?:\s+point)?|sub-?bullet|sub-?point|point|detail|accomplishment)\s*(?:saying|that|:)?\s*)?/i, "")
        .replace(/\s+\b(?:under|to|into)\s+(?:my\s+|the\s+)?.+$/i, "")
        .trim();

    if (!rawBulletText || rawBulletText.length < 3) {
      reply = "What exact bullet point text would you like me to add under that item?";
    } else {
      const workItems = resume.experience.filter((e) => !isInternshipEntry(e));
      const internItems = resume.experience.filter((e) => isInternshipEntry(e));

      const matchedExp = workItems.find(
        (e) => lower.includes(e.company.toLowerCase()) || lower.includes(e.jobTitle.toLowerCase())
      );
      const matchedIntern = internItems.find(
        (e) => lower.includes(e.company.toLowerCase()) || lower.includes(e.jobTitle.toLowerCase())
      );
      const matchedProj = resume.projects.find((p) => lower.includes(p.title.toLowerCase()));
      const matchedEdu = resume.education.find(
        (ed) => lower.includes(ed.institution.toLowerCase()) || lower.includes(ed.degree.toLowerCase())
      );
      const matchedCustom = resume.customSections.find((c) => lower.includes(c.title.toLowerCase()));

      let chosenSection: SupportedSection | null = null;
      let chosenTargetId: string | undefined;
      let chosenLabel = "";

      if (matchedCustom) {
        chosenSection = "customSections";
        chosenTargetId = matchedCustom.id;
        chosenLabel = matchedCustom.title;
      } else if (matchedProj || /\bproject\b/i.test(lower)) {
        const target = matchedProj || resume.projects[0];
        if (target) {
          chosenSection = "projects";
          chosenTargetId = target.id;
          chosenLabel = target.title;
        }
      } else if (matchedIntern || /\bintern/i.test(lower)) {
        const target = matchedIntern || internItems[0];
        if (target) {
          chosenSection = "internships";
          chosenTargetId = target.id;
          chosenLabel = `${target.jobTitle} at ${target.company}`;
        }
      } else if (matchedEdu || /\beducation|degree|university|college\b/i.test(lower)) {
        const target = matchedEdu || resume.education[0];
        if (target) {
          chosenSection = "education";
          chosenTargetId = target.id;
          chosenLabel = `${target.degree} at ${target.institution}`;
        }
      } else if (matchedExp || /\bexperience|work|job|role\b/i.test(lower)) {
        const target = matchedExp || workItems[0];
        if (target) {
          chosenSection = "experience";
          chosenTargetId = target.id;
          chosenLabel = `${target.jobTitle} at ${target.company}`;
        }
      } else {
        const secKeyword = message.match(/\b(publications?|volunteer|leadership)\b/i)?.[1];
        const secNorm = secKeyword ? normalizeSectionName(secKeyword) : null;
        if (secNorm) {
          chosenSection = secNorm;
          chosenLabel = secNorm;
        }
      }

      if (!chosenSection) {
        reply = "Which section or item (for example, a Work Experience role, Internship, Project, or Education entry) should I add this bullet under?";
      } else {
        const payload =
          chosenSection === "education"
            ? { addDetails: [rawBulletText] }
            : chosenSection === "customSections" ||
                chosenSection === "publications" ||
                chosenSection === "volunteer" ||
                chosenSection === "leadership"
              ? { addItems: [rawBulletText] }
              : { addBullets: [rawBulletText] };
        await emitProposal(
          chosenSection,
          "update",
          payload,
          `Added bullet point under "${chosenLabel || chosenSection}": "${rawBulletText}" while keeping all existing bullets.`,
          chosenTargetId
        );
        reply = `I staged adding **"${rawBulletText}"** under **${chosenLabel || chosenSection}** without removing your existing bullets. Click **Accept & Apply** to update your resume and PDF.`;
      }
    }
  }
  // 2e. Add, remove, hide, or show an entire resume section (offline fallback — works with or without literal word "section")
  else if (
    (() => {
      if (/\b(template|color|colour|font|move|reorder|rearrange|swap|switch|jobs?|openings?|postings?|linked\s*in|git\s*hub|ats)\b/i.test(lower)) {
        return false;
      }
      if (!/\b(add|create|include|enable|remove|delete|drop|erase|clear|get\s+rid\s+of|hide|show|unhide)\b/i.test(lower)) {
        return false;
      }
      if (/\bsection\b/i.test(lower)) return true;
      const bareMatch = message.match(
        /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:kindly\s+)?(?:add|create|include|enable|remove|delete|drop|erase|clear|get\s+rid\s+of|hide|show|unhide)\s+(?:the\s+|my\s+|a\s+|an\s+|all\s+(?:the\s+|my\s+)?|entire\s+|whole\s+)*([A-Za-z0-9 &/_-]{2,45}?)(?:\s+(?:from|in|to)\s+(?:the\s+|my\s+)?resume)?(?:\s+please)?[.!?]*$/i
      );
      if (!bareMatch?.[1]) return false;
      const clean = bareMatch[1].trim().replace(/^(?:the|my|a|an|all|entire|whole)\s+/i, "").trim();
      if (!clean || /^resume$/i.test(clean)) return false;
      if (resume.customSections.some((c) => c.title.toLowerCase() === clean.toLowerCase())) return true;
      const norm = normalizeSectionName(clean);
      if (!norm || ["template", "theme", "sectionOrder", "customSections", "personal"].includes(norm)) return false;
      const isAddOnlyVerb = !/\b(remove|delete|drop|erase|clear|get\s+rid\s+of|hide|show|unhide)\b/i.test(lower);
      if (isAddOnlyVerb && norm === "skills") return false;
      const hasAllWord = /\b(all|entire|whole)\b/i.test(lower);
      if (
        !hasAllWord &&
        ["projects", "certifications", "achievements", "languages", "references", "internships"].includes(norm) &&
        !clean.toLowerCase().endsWith("s")
      ) {
        return false;
      }
      return true;
    })()
  ) {
    const isRemove = /\b(remove|delete|drop|erase|clear|get\s+rid\s+of)\b/i.test(lower);
    const isHide = /\bhide\b/i.test(lower);
    const isShow = /\b(show|unhide)\b/i.test(lower);
    const action: "add" | "remove" | "hide" | "show" = isRemove
      ? "remove"
      : isHide
        ? "hide"
        : isShow
          ? "show"
          : "add";

    const sectionNameMatch =
      message.match(
        /\b(?:add|create|include|enable|remove|delete|drop|erase|clear|get\s+rid\s+of|hide|show|unhide)\s+(?:the\s+|a\s+|an\s+|my\s+|new\s+|entire\s+|whole\s+|all\s+|custom\s+)*(?:section\s+(?:called|named|for|titled)\s+)?["']?([A-Za-z0-9 &/_-]{2,50}?)["']?\s+section\b/i
      ) ||
      message.match(
        /\b(?:add|create|include|enable|remove|delete|drop|erase|clear|get\s+rid\s+of|hide|show|unhide)\s+(?:the\s+|my\s+|a\s+|an\s+|new\s+|entire\s+|whole\s+|custom\s+)*section\s+(?:called\s+|named\s+|for\s+|titled\s+)?["']?([A-Za-z0-9 &/_-]{2,50}?)["']?(?=$|[.:,;]|with\b|\s+(?:from|in|to)\b)/i
      ) ||
      message.match(
        /\bsection\s+(?:called|named|for|titled)\s+["']?([A-Za-z0-9 &/_-]{2,50}?)["']?(?=$|[.:,;]|with\b)/i
      ) ||
      message.match(
        /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:kindly\s+)?(?:add|create|include|enable|remove|delete|drop|erase|clear|get\s+rid\s+of|hide|show|unhide)\s+(?:the\s+|my\s+|a\s+|an\s+|all\s+(?:the\s+|my\s+)?|entire\s+|whole\s+)*([A-Za-z0-9 &/_-]{2,45}?)(?:\s+(?:from|in|to)\s+(?:the\s+|my\s+)?resume)?(?:\s+please)?[.!?]*$/i
      );

    const rawSecName =
      sectionNameMatch?.[1]
        ?.trim()
        .replace(/^(?:the|my|a|an|all|entire|whole|custom|section)\s+/gi, "")
        .replace(/\s+sections?$/i, "")
        .trim() || "";
    const withContentMatch = message.match(/\b(?:with|saying|content|:)\s+(.+)$/i)?.[1]?.trim();

    if (!rawSecName) {
      reply = `Which section would you like me to ${action} (for example: Certifications, Publications, Hackathons, Achievements, or Interests)?`;
    } else {
      const itemsList =
        withContentMatch && action === "add"
          ? withContentMatch
              .split(/\r?\n|;|,/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
      onEvent({
        event: "tool-call",
        data: { toolName: "manage_resume_section", input: { action, sectionName: rawSecName, items: itemsList } },
      });
      const secRes = await manageResumeSectionTool({
        resumeId: resume.id,
        userId,
        conversationId,
        action,
        sectionName: rawSecName,
        ...(withContentMatch && /^(summary|interests?)$/i.test(rawSecName)
          ? { content: withContentMatch }
          : itemsList
            ? { items: itemsList }
            : {}),
      });
      onEvent({
        event: "tool-result",
        data: { toolName: "manage_resume_section", output: secRes },
      });
      for (const prop of secRes.proposals) {
        createdProposals.push(prop);
        onEvent({ event: "proposal", data: prop });
      }
      reply =
        secRes.proposals.length > 0
          ? `${secRes.summary} Click **Accept & Apply** to update your resume and PDF.`
          : secRes.summary;
    }
  }
  // 3. Add skills
  else if (
    (lower.includes("add") || lower.includes("include")) &&
    (lower.includes("skill") || lower.includes("python") || lower.includes("typescript") || lower.includes("docker"))
  ) {
    const afterAdd = message
      .replace(/^.*?\b(?:add|include)\b/i, "")
      .replace(/\b(?:to|in|into)\s+(?:my\s+)?(?:[\w-]+\s+)?skills?\b.*$/i, "")
      .replace(/\bskills?\b/gi, "")
      .trim();
    const parsedSkills = afterAdd
      .split(/,|and|\//i)
      .map((s) => s.replace(/^and\s+/i, "").replace(/[.!?]+$/, "").trim())
      .filter((s) => s.length > 0 && s.length <= 40);

    if (parsedSkills.length === 0) {
      reply = "Which specific skills would you like me to add to your Skills section (for example: Python, TypeScript, PostgreSQL)?";
    } else {
      await emitProposal(
        "skills",
        "add",
        { skills: parsedSkills },
        `Added ${parsedSkills.join(", ")} to your Skills section.`
      );
      reply = `I staged adding **${parsedSkills.join(", ")}** to your Skills section. Review the diff card and click **Accept & Apply** to save and regenerate the PDF.`;
    }
  }
  // 4. Remove outdated project
  else if ((lower.includes("remove") || lower.includes("delete")) && lower.includes("project")) {
    if (resume.projects.length === 0) {
      reply = "Your resume does not currently list any projects to remove.";
    } else {
      const target =
        resume.projects.find((p) => lower.includes(p.title.toLowerCase())) ||
        (resume.projects.length === 1 || lower.includes("outdated") || lower.includes("oldest")
          ? resume.projects[resume.projects.length - 1]
          : undefined);
      if (!target) {
        const names = resume.projects.map((p) => p.title).join(", ");
        reply = `Which project would you like to remove? Your current projects are: ${names}.`;
      } else {
        await emitProposal(
          "projects",
          "remove",
          { title: target.title },
          `Removed project "${target.title}" from the Projects section.`,
          target.id
        );
        reply = `I staged removing the project **${target.title}**. Nothing has been deleted yet — click **Accept & Apply** to confirm or **Decline** to keep it.`;
      }
    }
  }
  // 5. Add new project
  else if ((lower.includes("add") || lower.includes("create")) && lower.includes("project")) {
    const titleMatch = message.match(/project(?:\s+called|\s+named|:)?\s+["']?([^"'\n,.]+)["']?/i);
    if (!titleMatch || /^(to my resume|please)$/i.test(titleMatch[1].trim())) {
      reply =
        "Please share these missing details to add the project:\n" +
        "1. Project title?\n" +
        "2. Technologies used?\n" +
        "3. Key deliverables or outcomes (and timeframe)?";
    } else {
      const title = titleMatch[1].trim();
      const techMatch = message.match(/(?:using|with|tech(?:nologies)?[:\s]+)([^.\n]+)/i);
      const technologies = techMatch
        ? techMatch[1].split(/,|and/i).map((t) => t.trim()).filter(Boolean)
        : [];
      await emitProposal(
        "projects",
        "add",
        {
          title,
          technologies,
          description: `Built ${title}${technologies.length ? ` using ${technologies.join(", ")}` : ""}.`,
          bullets: [`Built ${title}${technologies.length ? ` using ${technologies.join(", ")}` : ""}.`],
        },
        `Added project "${title}" to your Projects section.`
      );
      reply = `I staged a new project entry for **${title}**. Review the preview card and click **Accept & Apply** to save it.`;
    }
  }
  // 6. Improve summary / ATS-friendly / Backend Developer tailoring
  else if (
    lower.includes("summary") ||
    lower.includes("ats") ||
    lower.includes("backend developer") ||
    lower.includes("tailor") ||
    lower.includes("improve my resume")
  ) {
    const allSkills = resume.skills.flatMap((g) => g.skills);
    const skillHighlight = allSkills.slice(0, 5).join(", ");
    const roleLabel = lower.includes("backend")
      ? "Backend Developer"
      : resume.personal.jobTitle || "Software Engineer";
    const baseSummary = resume.summary.trim();
    const improvedSummary = baseSummary
      ? `${roleLabel} specializing in ${skillHighlight || "scalable software engineering"}. ${baseSummary
          .replace(/\bwas responsible for\b/gi, "Led")
          .replace(/\bworked on\b/gi, "Engineered")}`
      : `${roleLabel}${skillHighlight ? ` experienced in ${skillHighlight}` : ""}, focused on reliable architecture, clean APIs, and measurable engineering delivery.`;

    await emitProposal(
      "summary",
      "update",
      { summary: improvedSummary },
      lower.includes("ats")
        ? "Refined professional summary with ATS-friendly role alignment and verified existing skills without altering factual history."
        : "Enhanced professional summary clarity and impact using only facts already present in your resume."
    );
    reply =
      "I prepared an improved **Professional Summary** based strictly on your existing skills and background. Review the proposed text below and click **Accept & Apply** to apply it and refresh the PDF preview.";
  }
  // 6b. Rename role / job title
  else if (
    /(rename|change|update|set).*(role|title|headline)/i.test(lower) &&
    !/work experience description/i.test(lower)
  ) {
    const match = message.match(/\bto\s+["']?([^"'\n.]+)["']?$/i);
    const nextTitle = match ? match[1].trim() : "";
    if (!nextTitle) {
      reply = "What job title or role name would you like to set on your resume?";
    } else {
      await emitProposal(
        "personal",
        "update",
        { jobTitle: nextTitle },
        `Updated your target headline role title from "${resume.personal.jobTitle || "(none)"}" to "${nextTitle}".`
      );
      reply = `I staged updating your headline role to **${nextTitle}**. Click **Accept & Apply** on the preview card to save it and refresh the PDF.`;
    }
  }
  // 6c. Add work experience entry (offline fallback)
  else if (/(add|include|create).*(work\s*experience|experience|job|role\s+at)/i.test(lower)) {
    const compMatch =
      message.match(/\b(?:at|for)\s+([A-Z][\w.& -]{1,40}?)(?=\s+(?:where|as|from|since|in|on)\b|$|[.,])/i) ||
      message.match(/\b(?:at|for)\s+([^\s,]+(?:\s+[^\s,]+)?)/i);
    const roleMatch =
      message.match(/\bas\s+(?:a|an)\s+([^,.]+?)(?=\s+(?:from|at|for|since|in|using|with)\b|$|[.,])/i) ||
      message.match(/\brole\s+(?:of|as)?\s*([^,.]+?)(?=\s+(?:at|for|from|since)\b|$|[.,])/i);
    const company = compMatch?.[1]?.trim() || "";
    const jobTitle = roleMatch?.[1]?.trim() || "";
    if (!company || !jobTitle) {
      reply =
        "Please share the missing work experience details:\n" +
        "1. Company name and job title?\n" +
        "2. Start and end dates (month/year, or Present)?\n" +
        "3. Key responsibilities or achievements?";
    } else {
      await emitProposal(
        "experience",
        "add",
        {
          jobTitle,
          company,
          bullets: [`Worked as ${jobTitle} at ${company}.`],
          description: `Worked as ${jobTitle} at ${company}.`,
        },
        `Added work experience as "${jobTitle}" at "${company}" while preserving all existing work history.`
      );
      reply = `I staged adding **${jobTitle} at ${company}** to your Work Experience. Click **Accept & Apply** on the preview card to save it.`;
    }
  }
  // 7. Improve work experience
  else if (lower.includes("experience") || lower.includes("work")) {
    const workList = resume.experience.filter((e) => !isInternshipEntry(e));
    if (workList.length === 0) {
      reply = "You don't have any work experience entries yet. Share a role, company, and dates if you'd like me to add one.";
    } else {
      const target = workList[0];
      const existingBullets = target.bullets.length > 0
        ? target.bullets
        : target.description.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (existingBullets.length === 0) {
        reply = `Your role at **${target.company}** (${target.jobTitle}) has no description bullets yet. Tell me what you accomplished there so I can draft impactful bullets without fabricating facts.`;
      } else {
        const improvedBullets = strengthenBullets(existingBullets);
        await emitProposal(
          "experience",
          "update",
          { bullets: improvedBullets, description: improvedBullets.join("\n") },
          `Strengthened action verbs and ATS phrasing for "${target.jobTitle}" at "${target.company}" while preserving all underlying facts.`,
          target.id
        );
        reply = `I staged stronger, action-oriented wording for **${target.jobTitle} at ${target.company}**. Click **Accept & Apply** to save and update your PDF.`;
      }
    }
  }
  // 8. Refuse unrelated queries or summarize existing resume
  else if (
    isClearlyUnrelatedToResume(message, jobDescription) ||
    (!STOP_RESUME_TERMS.test(lower) && !/\b(hi|hello|hey|help|review|audit|overview|feedback|what can you|show)\b/i.test(lower))
  ) {
    reply = OUT_OF_SCOPE_REFUSAL;
  } else {
    const skillCount = resume.skills.reduce((acc, g) => acc + g.skills.length, 0);
    reply =
      `Here is what I currently see on **${resume.title}** (template: \`${resume.templateId}\`):\n` +
      `- **Candidate:** ${resume.personal.fullName || "Unnamed"} (${resume.personal.jobTitle || "No title set"})\n` +
      `- **Skills:** ${skillCount} listed\n` +
      `- **Work Experience:** ${resume.experience.length} entries\n` +
      `- **Projects:** ${resume.projects.length} entries\n` +
      `- **Education:** ${resume.education.length} entries\n\n` +
      `Ask me to add skills, rewrite your summary, improve experience bullets, add/remove projects, switch templates, or paste a job description to tailor your resume.`;
  }

  const tokens = reply.split(/(\s+)/);
  for (const token of tokens) {
    if (!token) continue;
    onEvent({ event: "text-delta", data: { delta: token } });
  }

  return { text: reply, proposals: createdProposals, actions: navigationActions, jobSuggestions, jobSearch };
}

const STOP_RESUME_TERMS =
  /\b(resume|cv|curriculum|summary|profile|skill|skills|experience|internship|internships|work history|employment|job|jobs|opening|openings|vacancy|vacancies|hiring|apply|career|careers|role|roles|title|headline|project|projects|education|degree|gpa|certification|certifications|language|achievement|award|publication|publications|volunteer|leadership|interest|reference|template|theme|color|colour|font|heading|header|margin|spacing|ats|tailor|bullet|bullets|sub-?bullet|sub-?point|detail|pdf|section|sections|order|reorder|move|transfer|portfolio|linkedin|linked\s+in|github|git\s+hub|proposal|accept|decline|suggest|suggestion|suggestions|recommend|recommendation|recommendations|uploaded|anywhere|city|location|hyderabad|bengaluru|bangalore|mumbai|delhi|pune|chennai|india)\b/i;

const CLEARLY_UNRELATED_PATTERNS = [
  /\b(weather|forecast|temperature|rain today|climate in)\b/i,
  /\b(recipe|cook|bake|biryani|pasta|pizza|ingredients for)\b/i,
  /\b(tell me a joke|funny joke|riddle|poem|haiku|bedtime story|write a story)\b/i,
  /\b(capital of|president of|prime minister of|who won the|world cup|ipl|score of|cricket match|football match)\b/i,
  /\b(horoscope|zodiac|astrology)\b/i,
  /\b(bitcoin price|stock price|crypto prediction|invest in)\b/i,
  /\b(solve this math|integral of|derivative of|what is \d+\s*[+\-*/]\s*\d+)\b/i,
  /\b(symptoms of|medical advice|diagnose|prescribe)\b/i,
  /\b(movie recommendation|song lyrics|netflix show)\b/i,
];

export const CHATBOT_NAME = "Rimo";

export const OUT_OF_SCOPE_REFUSAL =
  "I can't help with questions unrelated to your resume. I'm **Rimo**, your GetHired AI Resume Assistant, so I can only assist with inspecting or editing your resume sections, ATS optimization, tailoring to a job description, styling (colors, fonts, templates), profile links, and PDF export.";

export function getGreetingOrFarewellReply(message: string): string | null {
  const cleaned = message
    .toLowerCase()
    .replace(/[!.,?~'"`]+/g, " ")
    .replace(/\b(?:rimo|chatbot|bot|assistant|ai|there|friend|buddy|please)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return /\brimo\b/i.test(message)
      ? "Hi! I'm **Rimo**, your GetHired AI Resume Assistant. How can I help with your resume today?"
      : null;
  }

  const normalizedFarewell = cleaned
    .replace(/\b(?:ok|okay|alright|thanks|thank you|thankyou|ty|thx)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (
    /^(?:b+y+e+|good\s*bye|good\s+night|gn|see\s+(?:you|ya|u)(?:\s+(?:later|soon))?|cya|take\s+care|talk\s+(?:to\s+you\s+)?later|ttyl|catch\s+(?:you|ya)\s+later|have\s+a\s+(?:good|great|nice)\s+(?:day|evening|night|one))(?:\s+(?:b+y+e+|take\s+care))*$/i.test(
      normalizedFarewell || cleaned
    )
  ) {
    return "Bye! Best of luck with your applications — reach out to **Rimo** anytime you need help with your resume.";
  }

  if (
    /^(?:h+i+|h+e+y+|h+e+l+o+|hola|namaste|yo|sup|greetings|gm|ge|good\s+(?:morning|afternoon|evening|day)|how\s+are\s+(?:you|u)(?:\s+doing)?|what'?s\s+up|whats\s+up|who\s+are\s+(?:you|u)|what(?:'?s|\s+is)\s+(?:your|ur)\s+name)(?:\s+(?:h+i+|h+e+y+|h+e+l+o+|how\s+are\s+(?:you|u)(?:\s+doing)?|good\s+(?:morning|afternoon|evening)))*$/i.test(
      cleaned
    )
  ) {
    return "Hi! I'm **Rimo**, your GetHired AI Resume Assistant. How can I help you with your resume today?";
  }

  if (/^(?:thanks?(?:\s+you)?(?:\s+(?:so\s+much|very\s+much|a\s+lot))?|ty|thx)$/i.test(cleaned)) {
    return "You're welcome! Ask **Rimo** anytime if you want any more resume updates, or say bye when you're done.";
  }

  return null;
}

export function isClearlyUnrelatedToResume(message: string, jobDescription?: string): boolean {
  if (jobDescription && jobDescription.trim().length >= 30) return false;
  if (getGreetingOrFarewellReply(message)) return false;
  if (STOP_RESUME_TERMS.test(message)) return false;
  return CLEARLY_UNRELATED_PATTERNS.some((re) => re.test(message));
}

export async function executeAgentLoop(input: {
  resumeId: string;
  userId: string;
  conversationId: string;
  resume: BuilderResumePayload;
  uploadedExtractedText?: string | null;
  priorMessages: ModelMessage[];
  isNewDaySession?: boolean;
  currentDateLabel?: string;
  message: string;
  jobDescription?: string;
  modelOverride?: LanguageModel;
  maxToolSteps?: number;
  onEvent: (ev: StreamEvent) => void;
}): Promise<{
  assistantText: string;
  proposalsCreated: StoredProposal[];
  actions: ProfileNavigationAction[];
  jobSuggestions: JobOpeningsSuggestionResult | null;
  jobSearch: JobSearchResponse | null;
  provider: string;
  modelName: string;
}> {
  const resolved = resolveAIProvider({ modelOverride: input.modelOverride });
  input.onEvent({
    event: "meta",
    data: { conversationId: input.conversationId, provider: resolved.provider, model: resolved.modelName },
  });

  const proposalsCreated: StoredProposal[] = [];
  const navigationActions: ProfileNavigationAction[] = [];
  let jobSuggestions: JobOpeningsSuggestionResult | null = null;
  let jobSearch: JobSearchResponse | null = null;
  const recordNavigationAction = (action: ProfileNavigationAction) => {
    if (!navigationActions.some((a) => a.url === action.url)) {
      navigationActions.push(action);
      input.onEvent({ event: "navigation", data: action });
    }
  };
  let assistantText = "";

  if (!resolved.model) {
    if (env.nodeEnv !== "test") {
      throw new Error("AI_PROVIDER_NOT_CONFIGURED");
    }
    const res = await runDeterministicAssistantFallback({
      resumeId: input.resumeId,
      userId: input.userId,
      conversationId: input.conversationId,
      priorMessages: input.priorMessages,
      message: input.message,
      jobDescription: input.jobDescription,
      onEvent: input.onEvent,
    });
    assistantText = res.text;
    proposalsCreated.push(...res.proposals);
    navigationActions.push(...res.actions);
    jobSuggestions = res.jobSuggestions;
    jobSearch = res.jobSearch;
    return {
      assistantText,
      proposalsCreated,
      actions: navigationActions,
      jobSuggestions,
      jobSearch,
      provider: resolved.provider,
      modelName: resolved.modelName,
    };
  }

  let proposalsCreatedCountCheck = 0;
  let textAfterLastProposal = false;

  const tools = buildVercelAiToolset({
    resumeId: input.resumeId,
    userId: input.userId,
    conversationId: input.conversationId,
    onProposalCreated: (proposal) => {
      proposalsCreated.push(proposal);
      proposalsCreatedCountCheck = proposalsCreated.length;
      textAfterLastProposal = false;
      input.onEvent({ event: "proposal", data: proposal });
    },
  });

  const jdBlock = input.jobDescription?.trim()
    ? `\n\n[TARGET JOB DESCRIPTION PROVIDED BY USER]:\n${input.jobDescription.trim().slice(0, 12000)}`
    : "";

  const isGreetingOnly = !(input.jobDescription && input.jobDescription.trim().length >= 30) && Boolean(getGreetingOrFarewellReply(input.message));
  const scopedHistory = isGreetingOnly ? [] : input.priorMessages;
  const dateHeader = input.currentDateLabel
    ? `Current Date: ${input.currentDateLabel}${input.isNewDaySession ? " (User resumed this chat on a new day — treat earlier unfinished questions from previous days as closed unless explicitly referenced)" : ""}\n`
    : "";

  const messages: ModelMessage[] = [
    ...scopedHistory,
    {
      role: "user",
      content:
        `${dateHeader}Current Resume Context:\n${buildResumeContextSummary(input.resume, input.uploadedExtractedText)}${jdBlock}\n\n` +
        `[CURRENT USER MESSAGE — RESPOND STRICTLY TO THIS MESSAGE ONLY]:\n${input.message}`,
    },
  ];

  const allCandidates: Array<{ provider: string; modelName: string; model: LanguageModel }> = [
    { provider: resolved.provider, modelName: resolved.modelName, model: resolved.model },
    ...(resolved.fallbackModels || []),
  ];
  const candidateModels = input.modelOverride
    ? allCandidates
    : allCandidates.filter((c) => !isModelInCooldown(c.modelName));

  const maxSteps = Math.min(12, Math.max(1, input.maxToolSteps ?? env.aiMaxToolSteps));

  let lastStreamErr: unknown =
    candidateModels.length === 0
      ? new Error("All live AI models are temporarily cooled down after quota/503.")
      : null;

  for (let idx = 0; idx < candidateModels.length; idx += 1) {
    const candidate = candidateModels[idx];
    let emittedTextToUser = false;
    let toolCallsExecuted = 0;
    try {
      const result = streamText({
        model: candidate.model,
        system: AI_SYSTEM_INSTRUCTIONS,
        messages,
        tools,
        stopWhen: stepCountIs(maxSteps),
        maxRetries: 1,
        abortSignal: input.modelOverride ? undefined : AbortSignal.timeout(25_000),
      });

      for await (const part of result.fullStream) {
        if (part.type === "text-delta") {
          emittedTextToUser = true;
          if (proposalsCreatedCountCheck > 0 && part.text.trim()) {
            textAfterLastProposal = true;
          }
          assistantText += part.text;
          input.onEvent({ event: "text-delta", data: { delta: part.text } });
        } else if (part.type === "tool-call") {
          toolCallsExecuted += 1;
          input.onEvent({
            event: "tool-call",
            data: { toolName: part.toolName, input: part.input },
          });
        } else if (part.type === "tool-result") {
          input.onEvent({
            event: "tool-result",
            data: { toolName: part.toolName, output: part.output },
          });
          if (part.toolName === "open_profile_link" && part.output && typeof part.output === "object") {
            const out = part.output as ResolveProfileLinkResult;
            if (out.found && out.url) {
              recordNavigationAction({
                type: "open_url",
                platform: out.platform,
                url: out.url,
                label: out.label,
                source: out.source === "missing" ? "query" : out.source,
              });
            }
          } else if (part.toolName === "suggest_roles_and_openings" && part.output && typeof part.output === "object") {
            jobSuggestions = part.output as JobOpeningsSuggestionResult;
            input.onEvent({ event: "job-suggestions", data: jobSuggestions });
          } else if (part.toolName === "search_jobs" && part.output && typeof part.output === "object") {
            jobSearch = part.output as JobSearchResponse;
            input.onEvent({ event: "job-search", data: jobSearch });
          }
        } else if (part.type === "error") {
          const rawErr = part.error as any;
          if (rawErr instanceof Error) throw rawErr;
          const nestedMsg =
            rawErr?.message ||
            rawErr?.data?.error?.message ||
            rawErr?.responseBody ||
            (typeof rawErr === "string" ? rawErr : JSON.stringify(rawErr || "AI stream error"));
          throw new Error(String(nestedMsg));
        } else if ((part as any).type === "abort") {
          throw new Error("AI model request aborted/timed out.");
        }
      }
      if (!assistantText.trim() && proposalsCreated.length === 0) {
        if (toolCallsExecuted > 0) {
          assistantText =
            "I finished inspecting your resume details and reached the maximum tool-step limit for this turn. Please let me know the specific change you would like me to propose.";
          input.onEvent({ event: "text-delta", data: { delta: assistantText } });
        } else {
          throw new Error("AI model returned empty output.");
        }
      }
      lastStreamErr = null;
      break;
    } catch (err) {
      lastStreamErr = err;
      const msg = err instanceof Error ? err.message : String(err || "");
      const isRetryableError =
        /high demand|no longer available|not found|does not exist|not have access|model_not_found|404|503|429|quota|exceeded|rate.?limit|RESOURCE_EXHAUSTED|overloaded|deprecated|unsupported|timeout|timed out|aborted|fetch failed|ECONNRESET|ETIMEDOUT|empty output/i.test(
          msg
        );
      if (isRetryableError && !input.modelOverride) {
        markModelCooldown(candidate.modelName, msg);
      }
      if (!emittedTextToUser && isRetryableError) {
        continue;
      }
      if (proposalsCreated.length > 0 && isRetryableError) {
        lastStreamErr = null;
        break;
      }
      throw err;
    }
  }

  if (lastStreamErr) {
    throw lastStreamErr;
  }

  // Safeguard: enforce India-only job results and recover if live LLM skipped search_jobs or output US/table listings
  const hasJobIntent = /\b(jobs?|openings?|postings?|positions?|linkedin|naukri|indeed|portals?)\b/i.test(input.message);
  const leakedForeignListings =
    hasJobIntent &&
    !jobSearch &&
    NON_INDIA_LOCATION_PATTERN.test(assistantText) &&
    !/\bonly\s+provide\s+job\s+openings\s+located\s+in\s+india\b/i.test(assistantText);

  if (
    !jobSearch &&
    !jobSuggestions &&
    hasJobIntent &&
    (/\|\s*Title\s*\|/i.test(assistantText) ||
      /\[View Job\]/i.test(assistantText) ||
      leakedForeignListings ||
      /\b(?:live\s+postings?|linked\s*in.*portals?)\b/i.test(input.message)) &&
    !/which city should i search in/i.test(assistantText)
  ) {
    const inferredRole =
      input.message.match(/\b(?:jobs?|openings?|postings?|positions?)\s+for\s+([A-Za-z0-9.+/#&\s-]{2,60}?)(?=\s+\b(?:in|on|across|at)\b|\s*$|[.?])/i)?.[1]?.trim() ||
      input.message.match(/\b(?:show\s+(?:me\s+)?|find\s+)(?:live\s+)?([A-Za-z0-9.+/#&\s-]{2,60}?)\s+(?:jobs?|openings?|postings?|positions?)\b/i)?.[1]?.trim() ||
      input.resume.personal.jobTitle ||
      "Software Engineer";
    const rawInferredLoc =
      input.message.match(/\b(?:in|at|near|across)\s+(?:the\s+)?([A-Za-z][A-Za-z.\s,]{1,35}?)(?=\s*$|[.?])/i)?.[1]?.trim() ||
      ((NON_INDIA_LOCATION_PATTERN.test(input.message) || /\bU\.?S\.?A?\b/.test(input.message)) &&
      !INDIA_LOCATION_PATTERN.test(input.message) &&
      !/\b(?:us|foreign|global|american)[-\s]*based\s+compan/i.test(input.message)
        ? "USA"
        : input.resume.personal.location && isJobLocationInIndia(input.resume.personal.location)
          ? input.resume.personal.location
          : "India");
    const locCheck = validateIndiaRequestedLocation(rawInferredLoc);
    const safeLoc = locCheck.valid ? locCheck.normalizedLocation : rawInferredLoc;
    try {
      const recovered = await searchJobs(inferredRole, safeLoc);
      jobSearch = recovered;
      input.onEvent({ event: "job-search", data: recovered });
      if (!locCheck.valid) {
        const notice = `\n\n**Note:** ${recovered.message}`;
        assistantText += notice;
        input.onEvent({ event: "text-delta", data: { delta: notice } });
      }
      if (recovered.portal_links && recovered.portal_links.length > 0) {
        const portalMarkdown =
          `\n\n**Verified Live Links Across LinkedIn & Job Portals (${recovered.role} · ${locCheck.valid ? recovered.location : "India"})**\n` +
          recovered.portal_links.map((p) => `- [${p.label}](${p.url})`).join("\n");
        assistantText += portalMarkdown;
        input.onEvent({ event: "text-delta", data: { delta: portalMarkdown } });
      }
    } catch {
      // Best-effort safeguard should not break completed stream
    }
  }

  if (proposalsCreated.length > 0 && !textAfterLastProposal) {
    const bulletSummary = proposalsCreated
      .map((p) => `- **${p.section}** (${p.operation}): ${p.explanation}`)
      .join("\n");
    const appendix =
      `\n\nHere is what I staged for your review:\n${bulletSummary}\n\n` +
      `Nothing has been saved yet — click **Accept & Apply** on each card (or **Accept All** if multiple edits are staged) to update your resume and PDF.`;
    const suffix = assistantText.trim() ? appendix : appendix.trimStart();
    assistantText += suffix;
    input.onEvent({ event: "text-delta", data: { delta: suffix } });
  }

  return {
    assistantText,
    proposalsCreated,
    actions: navigationActions,
    jobSuggestions,
    jobSearch,
    provider: resolved.provider,
    modelName: resolved.modelName,
  };
}
