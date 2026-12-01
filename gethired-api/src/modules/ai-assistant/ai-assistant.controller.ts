import type { Request, Response } from "express";
import { createResumeVersionSnapshot, getOwnedResumeRow } from "@/services/resume-snapshot";
import {
  AliasProposalActionBodySchema,
  ApplyProposalBodySchema,
  ChatRequestSchema,
  CreateVersionBodySchema,
  JdTailorInputSchema,
  ProposalCreateInputSchema,
  ResumeChatAliasRequestSchema,
  UuidParamSchema,
} from "./ai-assistant.schemas";
import {
  analyzeJobDescriptionTool,
  applyResumeEditTool,
  clearConversationHistory,
  getConversationHistory,
  getProposalTool,
  listProposals,
  listResumeVersions,
  proposeResumeEditTool,
  rejectResumeEditTool,
  streamAssistantChat,
  undoResumeEditTool,
} from "./ai-assistant.service";

function handleSafeError(res: Response, err: unknown) {
  const msg = err instanceof Error ? err.message : "";
  if (msg === "RESUME_NOT_FOUND") {
    res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
    return;
  }
  if (msg === "PROPOSAL_NOT_FOUND") {
    res.status(404).json({ error: "NOT_FOUND", message: "Proposal not found." });
    return;
  }
  if (msg === "VERSION_NOT_FOUND" || msg === "NO_VERSIONS_AVAILABLE") {
    res.status(404).json({ error: "NOT_FOUND", message: "Requested resume version was not found." });
    return;
  }
  if (msg === "CONVERSATION_NOT_FOUND") {
    res.status(404).json({ error: "NOT_FOUND", message: "Conversation not found." });
    return;
  }
  if (msg === "DIRECT_AI_APPLY_FORBIDDEN") {
    res.status(403).json({
      error: "DIRECT_AI_APPLY_FORBIDDEN",
      message: "Pending proposals require explicit user approval via the Accept endpoint.",
    });
    return;
  }
  if (msg === "AI_PROVIDER_NOT_CONFIGURED") {
    res.status(503).json({
      error: "AI_PROVIDER_NOT_CONFIGURED",
      message: "No live AI provider API key is configured on the backend. Set GROQ_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY in backend .env.",
    });
    return;
  }
  if (/rate.?limit|429|quota|TPM/i.test(msg)) {
    res.status(429).json({
      error: "AI_RATE_LIMITED",
      message: "AI provider rate limit reached temporarily. Please wait a few seconds and try again.",
    });
    return;
  }
  if (/timeout|timed out|aborted/i.test(msg)) {
    res.status(504).json({
      error: "AI_TIMEOUT",
      message: "The AI model took too long to respond. Please try again.",
    });
    return;
  }
  if (msg === "VERSION_CONFLICT") {
    res.status(409).json({
      error: "VERSION_CONFLICT",
      message: "Resume was modified since this proposal was generated. Refresh and re-propose or force apply.",
    });
    return;
  }
  if (msg.startsWith("PROPOSAL_ALREADY_")) {
    res.status(409).json({ error: msg, message: "This proposal has already been processed." });
    return;
  }
  if (msg.startsWith("Unsupported ")) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: msg });
    return;
  }
  console.error("[AiAssistantController] Safe error:", msg || "unexpected error");
  res.status(500).json({ error: "AI_ASSISTANT_ERROR", message: "Unable to process AI assistant request." });
}

function validateResumeId(req: Request, res: Response): string | null {
  const parsed = UuidParamSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: "INVALID_RESUME_ID", message: "Resume ID must be a valid UUID." });
    return null;
  }
  return parsed.data;
}

function validateProposalIdParam(req: Request, res: Response): string | null {
  const parsed = UuidParamSchema.safeParse(req.params.proposalId);
  if (!parsed.success) {
    res.status(400).json({ error: "INVALID_PROPOSAL_ID", message: "Proposal ID must be a valid UUID." });
    return null;
  }
  return parsed.data;
}

async function executeChatRequest(
  req: Request,
  res: Response,
  input: {
    resumeId: string;
    userId: string;
    message: string;
    conversationId?: string;
    jobDescription?: string;
  }
) {
  const owned = await getOwnedResumeRow(input.resumeId, input.userId);
  if (!owned) {
    res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
    return;
  }

  const wantsJson = req.headers.accept === "application/json" && req.query.stream !== "true";
  if (wantsJson) {
    const result = await streamAssistantChat({
      resumeId: input.resumeId,
      userId: input.userId,
      message: input.message,
      conversationId: input.conversationId,
      jobDescription: input.jobDescription,
      onEvent: () => undefined,
    });
    res.json(result);
    return;
  }

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const writeSse = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    await streamAssistantChat({
      resumeId: input.resumeId,
      userId: input.userId,
      message: input.message,
      conversationId: input.conversationId,
      jobDescription: input.jobDescription,
      onEvent: (ev) => writeSse(ev.event, ev.data),
    });
  } catch (err) {
    writeSse("error", {
      message: err instanceof Error ? err.message : "Failed to stream AI response.",
    });
  } finally {
    res.end();
  }
}

export async function postChatController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");

  const parsed = ChatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message || "Invalid chat request." });
    return;
  }

  try {
    await executeChatRequest(req, res, {
      resumeId,
      userId,
      message: parsed.data.message,
      conversationId: parsed.data.conversationId,
      jobDescription: parsed.data.jobDescription,
    });
  } catch (err) {
    if (!res.headersSent) {
      handleSafeError(res, err);
    }
  }
}

export async function postResumeChatAliasController(req: Request, res: Response) {
  const userId = String(res.locals.user?.id || "");
  const parsed = ResumeChatAliasRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message || "Invalid chat request." });
    return;
  }

  try {
    await executeChatRequest(req, res, {
      resumeId: parsed.data.resumeId,
      userId,
      message: parsed.data.message,
      conversationId: parsed.data.conversationId,
      jobDescription: parsed.data.jobDescription,
    });
  } catch (err) {
    if (!res.headersSent) {
      handleSafeError(res, err);
    }
  }
}

export async function getResumeChatAliasController(req: Request, res: Response) {
  const resumeParsed = UuidParamSchema.safeParse(req.query.resumeId);
  if (!resumeParsed.success) {
    res.status(400).json({ error: "INVALID_RESUME_ID", message: "resumeId query parameter must be a valid UUID." });
    return;
  }
  const conversationId = typeof req.query.conversationId === "string" ? req.query.conversationId : undefined;
  if (conversationId && !UuidParamSchema.safeParse(conversationId).success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "Invalid conversationId." });
    return;
  }
  const userId = String(res.locals.user?.id || "");
  try {
    const history = await getConversationHistory(resumeParsed.data, userId, conversationId);
    res.json(history);
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function listProposalsAliasController(req: Request, res: Response) {
  const resumeParsed = UuidParamSchema.safeParse(req.query.resumeId);
  if (!resumeParsed.success) {
    res.status(400).json({ error: "INVALID_RESUME_ID", message: "resumeId query parameter must be a valid UUID." });
    return;
  }
  const userId = String(res.locals.user?.id || "");
  try {
    const proposals = await listProposals(resumeParsed.data, userId);
    res.json({ proposals });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function getChatHistoryController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");
  const conversationId = typeof req.query.conversationId === "string" ? req.query.conversationId : undefined;
  if (conversationId && !UuidParamSchema.safeParse(conversationId).success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "Invalid conversationId." });
    return;
  }
  try {
    const history = await getConversationHistory(resumeId, userId, conversationId);
    res.json(history);
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function clearChatHistoryController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");
  const conversationId = typeof req.query.conversationId === "string" ? req.query.conversationId : undefined;
  try {
    const result = await clearConversationHistory(resumeId, userId, conversationId);
    res.json(result);
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function createProposalController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");
  const parsed = ProposalCreateInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message || "Invalid proposal payload." });
    return;
  }
  try {
    const proposal = await proposeResumeEditTool({
      resumeId,
      userId,
      conversationId: parsed.data.conversationId,
      section: parsed.data.section,
      operation: parsed.data.operation,
      targetId: parsed.data.targetId,
      proposedData: parsed.data.proposedData,
      explanation: parsed.data.explanation,
    });
    res.status(201).json({ proposal });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function listProposalsController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");
  try {
    const proposals = await listProposals(resumeId, userId);
    res.json({ proposals });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function getProposalController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const proposalId = validateProposalIdParam(req, res);
  if (!proposalId) return;
  const userId = String(res.locals.user?.id || "");
  try {
    const proposal = await getProposalTool(resumeId, proposalId, userId);
    if (!proposal) {
      res.status(404).json({ error: "NOT_FOUND", message: "Proposal not found." });
      return;
    }
    res.json({ proposal });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function applyProposalController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const proposalId = validateProposalIdParam(req, res);
  if (!proposalId) return;
  const bodyParsed = ApplyProposalBodySchema.safeParse(req.body || {});
  if (!bodyParsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "Invalid apply payload." });
    return;
  }
  const userId = String(res.locals.user?.id || "");
  try {
    const applied = await applyResumeEditTool({
      resumeId,
      proposalId,
      userId,
      force: bodyParsed.data.force,
      approvedByUser: true,
    });
    res.json({
      success: true,
      ...applied,
    });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function acceptProposalAliasController(req: Request, res: Response) {
  const proposalId = validateProposalIdParam(req, res);
  if (!proposalId) return;
  const bodyParsed = AliasProposalActionBodySchema.safeParse(req.body || {});
  if (!bodyParsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "Invalid accept payload." });
    return;
  }
  const userId = String(res.locals.user?.id || "");
  try {
    const applied = await applyResumeEditTool({
      proposalId,
      userId,
      resumeId: bodyParsed.data.resumeId,
      force: bodyParsed.data.force,
      approvedByUser: true,
    });
    res.json({
      success: true,
      ...applied,
    });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function rejectProposalController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const proposalId = validateProposalIdParam(req, res);
  if (!proposalId) return;
  const userId = String(res.locals.user?.id || "");
  try {
    const result = await rejectResumeEditTool({
      resumeId,
      proposalId,
      userId,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function declineProposalAliasController(req: Request, res: Response) {
  const proposalId = validateProposalIdParam(req, res);
  if (!proposalId) return;
  const bodyParsed = AliasProposalActionBodySchema.safeParse(req.body || {});
  if (!bodyParsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "Invalid decline payload." });
    return;
  }
  const userId = String(res.locals.user?.id || "");
  try {
    const result = await rejectResumeEditTool({
      proposalId,
      userId,
      resumeId: bodyParsed.data.resumeId,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function tailorJdController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");
  const parsed = JdTailorInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message || "Invalid job description." });
    return;
  }
  try {
    const analysis = await analyzeJobDescriptionTool({
      resumeId,
      userId,
      jobDescription: parsed.data.jobDescription,
      targetRole: parsed.data.targetRole,
    });
    res.json({ analysis });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function listVersionsController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");
  try {
    const versions = await listResumeVersions(resumeId, userId);
    res.json({ versions });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function createVersionController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const userId = String(res.locals.user?.id || "");
  const parsed = CreateVersionBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "Version label is required." });
    return;
  }
  try {
    const owned = await getOwnedResumeRow(resumeId, userId);
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const created = await createResumeVersionSnapshot({
      resumeId,
      label: parsed.data.label,
      changeDescription: parsed.data.changeDescription || parsed.data.label,
      userId,
    });
    res.status(201).json({ version: created });
  } catch (err) {
    handleSafeError(res, err);
  }
}

export async function restoreVersionController(req: Request, res: Response) {
  const resumeId = validateResumeId(req, res);
  if (!resumeId) return;
  const versionParsed = UuidParamSchema.safeParse(req.params.versionId);
  if (!versionParsed.success) {
    res.status(400).json({ error: "INVALID_VERSION_ID", message: "Version ID must be a valid UUID." });
    return;
  }
  const userId = String(res.locals.user?.id || "");
  try {
    const restored = await undoResumeEditTool({
      resumeId,
      userId,
      versionId: versionParsed.data,
    });
    res.json({
      success: true,
      message: "Resume version restored successfully.",
      ...restored,
    });
  } catch (err) {
    handleSafeError(res, err);
  }
}
