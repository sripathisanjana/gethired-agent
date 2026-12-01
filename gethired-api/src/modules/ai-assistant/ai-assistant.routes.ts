import { Router } from "express";
import { requireAuth } from "@/middlewares/auth";
import { aiRateLimit } from "@/middlewares/rate-limit";
import {
  acceptProposalAliasController,
  applyProposalController,
  clearChatHistoryController,
  createProposalController,
  createVersionController,
  declineProposalAliasController,
  getChatHistoryController,
  getProposalController,
  getResumeChatAliasController,
  listProposalsAliasController,
  listProposalsController,
  listVersionsController,
  postChatController,
  postResumeChatAliasController,
  rejectProposalController,
  restoreVersionController,
  tailorJdController,
} from "./ai-assistant.controller";

const router = Router({ mergeParams: true });

router.use(requireAuth);

// AI Assistant endpoints mounted under /api/resumes/:id
router.get("/:id/ai/chat", getChatHistoryController);
router.post("/:id/ai/chat", aiRateLimit, postChatController);
router.delete("/:id/ai/chat", clearChatHistoryController);
router.post("/:id/ai/tailor", aiRateLimit, tailorJdController);

router.get("/:id/ai/proposals", listProposalsController);
router.post("/:id/ai/proposals", aiRateLimit, createProposalController);
router.get("/:id/ai/proposals/:proposalId", getProposalController);
router.post("/:id/ai/proposals/:proposalId/apply", applyProposalController);
router.post("/:id/ai/proposals/:proposalId/accept", applyProposalController);
router.post("/:id/ai/proposals/:proposalId/reject", rejectProposalController);
router.post("/:id/ai/proposals/:proposalId/decline", rejectProposalController);

// Resume Version History & Restore
router.get("/:id/versions", listVersionsController);
router.post("/:id/versions", createVersionController);
router.post("/:id/versions/:versionId/restore", restoreVersionController);

// Top-level AI routes mounted under /api/ai
export const aiResumeAliasRouter = Router();
aiResumeAliasRouter.use(requireAuth);
aiResumeAliasRouter.get("/resume-chat", getResumeChatAliasController);
aiResumeAliasRouter.post("/resume-chat", aiRateLimit, postResumeChatAliasController);
aiResumeAliasRouter.get("/resume-chat/proposals", listProposalsAliasController);
aiResumeAliasRouter.post("/resume-chat/proposals/:proposalId/accept", acceptProposalAliasController);
aiResumeAliasRouter.post("/resume-chat/proposals/:proposalId/decline", declineProposalAliasController);

export default router;
