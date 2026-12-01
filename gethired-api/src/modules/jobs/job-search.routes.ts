import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "@/middlewares/auth";
import { searchJobs } from "./job-search.service";

const router = Router();
router.use(requireAuth);

const JobsQuerySchema = z.object({
  role: z.string().trim().min(1, "role is required").max(120),
  location: z.string().trim().min(1, "location is required").max(120),
  next_page_token: z.string().trim().max(2048).optional(),
});

// GET /api/jobs (and /jobs) — fetches paginated job listings for the UI "Show more jobs" button
router.get("/", async (req, res, next) => {
  try {
    const parsed = JobsQuerySchema.safeParse({
      role: typeof req.query.role === "string" ? req.query.role : "",
      location: typeof req.query.location === "string" ? req.query.location : "",
      next_page_token: typeof req.query.next_page_token === "string" ? req.query.next_page_token : undefined,
    });

    if (!parsed.success) {
      res.status(400).json({
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message || "Both role and location query parameters are required.",
      });
      return;
    }

    const result = await searchJobs(
      parsed.data.role,
      parsed.data.location,
      parsed.data.next_page_token
    );

    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
