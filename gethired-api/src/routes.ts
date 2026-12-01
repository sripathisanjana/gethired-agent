import { Router } from "express";
import authRouter from "@/modules/auth/routes";
import resumesRouter from "@/modules/resumes/routes";
import jobSearchRouter from "@/modules/jobs/job-search.routes";
import { aiResumeAliasRouter } from "@/modules/ai-assistant/ai-assistant.routes";

const router = Router();

router.use("/auth", authRouter);
router.use("/resumes", resumesRouter);
router.use("/jobs", jobSearchRouter);
router.use("/ai", aiResumeAliasRouter);

export default router;
