import { and, asc, desc, eq, or } from "drizzle-orm";
import type { LanguageModel, ModelMessage } from "ai";
import { db } from "@/db";
import {
  aiChatMessages,
  aiResumeProposals,
  chatConversations,
  resumeVersions,
} from "@/db/schema";
import { getOwnedResumeRow } from "@/services/resume-snapshot";
import { AI_SYSTEM_INSTRUCTIONS } from "./ai-assistant.instructions";
import { executeAgentLoop, type StreamEvent } from "./ai-assistant.agent";
import { resolveAIProvider } from "./ai-assistant.provider";
import { normalizeSectionName, type StoredProposal } from "./ai-assistant.schemas";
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
  type ProfileNavigationAction,
} from "./ai-assistant.tool-executor";
import {
  buildRoleSuggestionsFromResume,
  suggestRoleAndJobOpeningsTool,
  type JobOpeningsSuggestionResult,
} from "./ai-assistant.job-openings";
import { searchJobs, type JobSearchResponse } from "@/modules/jobs/job-search.service";

export { AI_SYSTEM_INSTRUCTIONS, type StreamEvent };

async function ensureConversation(resumeId: string, userId: string, conversationId?: string) {
  if (conversationId) {
    const [existing] = await db
      .select()
      .from(chatConversations)
      .where(
        and(
          eq(chatConversations.id, conversationId),
          eq(chatConversations.resumeId, resumeId),
          eq(chatConversations.userId, userId)
        )
      )
      .limit(1);
    if (!existing) throw new Error("CONVERSATION_NOT_FOUND");
    return existing.id;
  }

  const [existingForResume] = await db
    .select()
    .from(chatConversations)
    .where(and(eq(chatConversations.resumeId, resumeId), eq(chatConversations.userId, userId)))
    .orderBy(desc(chatConversations.updatedAt))
    .limit(1);
  if (existingForResume) return existingForResume.id;

  const [created] = await db
    .insert(chatConversations)
    .values({ resumeId, userId, title: "Resume Assistant Chat" })
    .returning();
  return created.id;
}

export async function getConversationHistory(resumeId: string, userId: string, conversationId?: string) {
  const owned = await getOwnedResumeRow(resumeId, userId);
  if (!owned) throw new Error("RESUME_NOT_FOUND");

  const convRows = conversationId
    ? await db
        .select()
        .from(chatConversations)
        .where(
          and(
            eq(chatConversations.id, conversationId),
            eq(chatConversations.resumeId, resumeId),
            eq(chatConversations.userId, userId)
          )
        )
        .limit(1)
    : await db
        .select()
        .from(chatConversations)
        .where(and(eq(chatConversations.resumeId, resumeId), eq(chatConversations.userId, userId)))
        .orderBy(desc(chatConversations.updatedAt))
        .limit(1);

  const resolvedMeta = resolveAIProvider();

  const conv = convRows[0];
  if (!conv) {
    const pendingProposals = await getPendingProposalsTool(resumeId, userId);
    return {
      conversationId: null,
      provider: resolvedMeta.provider,
      model: resolvedMeta.modelName,
      messages: [],
      proposals: pendingProposals,
    };
  }

  const messages = await db
    .select()
    .from(aiChatMessages)
    .where(eq(aiChatMessages.conversationId, conv.id))
    .orderBy(asc(aiChatMessages.createdAt));

  // Include both conversation proposals and any pending proposals for this resume so pending state always survives refreshes
  const proposals = await db
    .select()
    .from(aiResumeProposals)
    .where(
      and(
        eq(aiResumeProposals.resumeId, resumeId),
        eq(aiResumeProposals.userId, userId),
        or(eq(aiResumeProposals.conversationId, conv.id), eq(aiResumeProposals.status, "pending"))
      )
    )
    .orderBy(asc(aiResumeProposals.createdAt));

  return {
    conversationId: conv.id,
    provider: resolvedMeta.provider,
    model: resolvedMeta.modelName,
    messages: messages.map((m) => ({
      id: m.id,
      role: m.role as "user" | "assistant",
      content: m.message,
      message: m.message,
      proposalIds:
        m.metadata && typeof m.metadata === "object" && Array.isArray((m.metadata as any).proposalIds)
          ? ((m.metadata as any).proposalIds as string[])
          : undefined,
      actions:
        m.metadata && typeof m.metadata === "object" && Array.isArray((m.metadata as any).actions)
          ? ((m.metadata as any).actions as ProfileNavigationAction[])
          : undefined,
      jobSuggestions:
        m.metadata && typeof m.metadata === "object" && (m.metadata as any).jobSuggestions
          ? ((m.metadata as any).jobSuggestions as JobOpeningsSuggestionResult)
          : undefined,
      jobSearch:
        m.metadata && typeof m.metadata === "object" && (m.metadata as any).jobSearch
          ? ((m.metadata as any).jobSearch as JobSearchResponse)
          : undefined,
      metadata: m.metadata ?? undefined,
      createdAt: m.createdAt.toISOString(),
    })),
    proposals: proposals.map(mapProposalRow),
  };
}

export async function clearConversationHistory(resumeId: string, userId: string, conversationId?: string) {
  const owned = await getOwnedResumeRow(resumeId, userId);
  if (!owned) throw new Error("RESUME_NOT_FOUND");

  if (conversationId) {
    await db
      .delete(chatConversations)
      .where(
        and(
          eq(chatConversations.id, conversationId),
          eq(chatConversations.resumeId, resumeId),
          eq(chatConversations.userId, userId)
        )
      );
  } else {
    await db
      .delete(chatConversations)
      .where(and(eq(chatConversations.resumeId, resumeId), eq(chatConversations.userId, userId)));
  }
  return { cleared: true };
}

export async function streamAssistantChat(input: {
  resumeId: string;
  userId: string;
  message: string;
  conversationId?: string;
  jobDescription?: string;
  modelOverride?: LanguageModel;
  maxToolSteps?: number;
  onEvent: (ev: StreamEvent) => void;
}): Promise<{
  conversationId: string;
  message: string;
  proposals: StoredProposal[];
  actions: ProfileNavigationAction[];
  jobSuggestions?: JobOpeningsSuggestionResult | null;
  jobSearch?: JobSearchResponse | null;
}> {
  const owned = await getOwnedResumeRow(input.resumeId, input.userId);
  if (!owned) throw new Error("RESUME_NOT_FOUND");

  const conversationId = await ensureConversation(input.resumeId, input.userId, input.conversationId);
  const { resume, metadata } = await getResumeTool(input.resumeId, input.userId);

  const recentHistoryDesc = await db
    .select()
    .from(aiChatMessages)
    .where(eq(aiChatMessages.conversationId, conversationId))
    .orderBy(desc(aiChatMessages.createdAt))
    .limit(10);
  const rawHistory = [...recentHistoryDesc].reverse();

  // Keep only complete [user -> assistant] pairs so failed/unanswered old queries never hijack new requests
  const pairedMessages: ModelMessage[] = [];
  let lastCompletedCreatedAt: Date | null = null;
  for (let i = 0; i < rawHistory.length; i++) {
    const cur = rawHistory[i];
    const next = rawHistory[i + 1];
    if (cur?.role === "user" && next?.role === "assistant") {
      pairedMessages.push({ role: "user", content: cur.message });
      pairedMessages.push({ role: "assistant", content: next.message });
      lastCompletedCreatedAt = next.createdAt;
      i += 1;
    }
  }
  const priorMessages = pairedMessages.slice(-6);

  const now = new Date();
  const toLocalDateKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const currentDateLabel = toLocalDateKey(now);
  const isNewDaySession = Boolean(lastCompletedCreatedAt && toLocalDateKey(lastCompletedCreatedAt) !== currentDateLabel);

  const { assistantText, proposalsCreated, actions, jobSuggestions, jobSearch } = await executeAgentLoop({
    resumeId: input.resumeId,
    userId: input.userId,
    conversationId,
    resume,
    uploadedExtractedText: metadata.uploadedExtractedText,
    priorMessages,
    isNewDaySession,
    currentDateLabel,
    message: input.message,
    jobDescription: input.jobDescription,
    modelOverride: input.modelOverride,
    maxToolSteps: input.maxToolSteps,
    onEvent: input.onEvent,
  });

  // Persist user + assistant messages together after execution succeeds so errored turns leave no dangling prompt
  const userCreatedAt = new Date();
  const assistantCreatedAt = new Date(userCreatedAt.getTime() + 1);

  await db.insert(aiChatMessages).values({
    conversationId,
    resumeId: input.resumeId,
    userId: input.userId,
    role: "user",
    message: input.message,
    createdAt: userCreatedAt,
  });

  await db.insert(aiChatMessages).values({
    conversationId,
    resumeId: input.resumeId,
    userId: input.userId,
    role: "assistant",
    message: assistantText,
    metadata: {
      proposalIds: proposalsCreated.map((p) => p.proposalId),
      ...(actions.length > 0 ? { actions } : {}),
      ...(jobSuggestions ? { jobSuggestions } : {}),
      ...(jobSearch ? { jobSearch } : {}),
    },
    createdAt: assistantCreatedAt,
  });

  await db
    .update(chatConversations)
    .set({ updatedAt: assistantCreatedAt })
    .where(eq(chatConversations.id, conversationId));

  input.onEvent({
    event: "done",
    data: {
      conversationId,
      message: assistantText,
      createdAt: assistantCreatedAt.toISOString(),
      proposals: proposalsCreated,
      actions,
      ...(jobSuggestions ? { jobSuggestions } : {}),
      ...(jobSearch ? { jobSearch } : {}),
    },
  });

  return {
    conversationId,
    message: assistantText,
    proposals: proposalsCreated,
    actions,
    ...(jobSuggestions ? { jobSuggestions } : {}),
    ...(jobSearch ? { jobSearch } : {}),
  };
}

export async function listResumeVersions(resumeId: string, userId: string) {
  const owned = await getOwnedResumeRow(resumeId, userId);
  if (!owned) throw new Error("RESUME_NOT_FOUND");

  const rows = await db
    .select()
    .from(resumeVersions)
    .where(eq(resumeVersions.resumeId, resumeId))
    .orderBy(desc(resumeVersions.versionNumber), desc(resumeVersions.createdAt));

  return rows.map((row) => {
    let builderData: unknown = null;
    try {
      const parsed = JSON.parse(row.snapshot);
      builderData = parsed.builder ?? parsed;
    } catch {
      builderData = null;
    }
    return {
      id: row.id,
      resumeId: row.resumeId,
      versionNumber: row.versionNumber,
      label: row.label,
      changeDescription: row.changeDescription || row.label,
      resumeData: builderData,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export async function listProposals(resumeId: string, userId: string) {
  const owned = await getOwnedResumeRow(resumeId, userId);
  if (!owned) throw new Error("RESUME_NOT_FOUND");

  const rows = await db
    .select()
    .from(aiResumeProposals)
    .where(and(eq(aiResumeProposals.resumeId, resumeId), eq(aiResumeProposals.userId, userId)))
    .orderBy(desc(aiResumeProposals.createdAt));

  return rows.map(mapProposalRow);
}

export {
  analyzeJobDescriptionTool,
  applyApprovedEditTool,
  applyResumeEditTool,
  ATS_SECTION_WEIGHTS,
  buildRoleSuggestionsFromResume,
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
  moveResumeContentTool,
  normalizeSectionName,
  normalizeSocialProfileUrl,
  proposeResumeEditTool,
  rejectResumeEditTool,
  resolveProfileLinkTool,
  searchJobs,
  suggestRoleAndJobOpeningsTool,
  undoResumeEditTool,
};
