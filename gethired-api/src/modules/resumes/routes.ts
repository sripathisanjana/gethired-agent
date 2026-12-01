import { Router } from "express";
import { and, desc, eq, isNull } from "drizzle-orm";
import multer from "multer";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { z } from "zod";
import { db } from "@/db";
import {
  achievements,
  certifications,
  education,
  experiences,
  personalInformation,
  projects,
  resumes,
  resumeUploads,
  resumeVersions,
  skills,
} from "@/db/schema";
import { requireAuth } from "@/middlewares/auth";
import {
  getOwnedResumeRow,
  getResumeSnapshot,
  nextMonotonicTimestamp,
  snapshotToBuilderResume,
  touchResumeUpdatedAt,
} from "@/services/resume-snapshot";
import { inferSkillCategoryFromName, normalizeSkillCategory } from "@/types/canonical-resume";
import { extractSkillsFromCorpus } from "@/modules/ai-assistant/ai-assistant.job-openings";
import aiAssistantRouter from "@/modules/ai-assistant/ai-assistant.routes";

const router = Router();
router.use(requireAuth);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
router.param("id", (req, res, next, val) => {
  const id = Array.isArray(val) ? val[0] : String(val || "");
  if (!UUID_REGEX.test(id)) {
    res.status(400).json({ error: "INVALID_RESUME_ID", message: "Resume id must be a valid UUID." });
    return;
  }
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function optionalDate(val?: string | null): Date | null {
  if (!val) return null;
  const s = val.trim();
  if (!s || /^present|current$/i.test(s)) return null;
  if (/^\d{4}-\d{2}$/.test(s)) {
    const d = new Date(`${s}-01T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseExtractedResumeText(text: string) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const firstLine = lines[0] && lines[0].length < 110 && !/@/.test(lines[0]) ? lines[0] : "Uploaded Resume";

  let fullName = firstLine;
  let jobTitle: string | null = null;
  const headerSplit = firstLine.match(/^(.{2,60}?)\s[-|–—]\s(.{3,80})$/);
  if (headerSplit) {
    fullName = headerSplit[1].trim();
    jobTitle = headerSplit[2].trim();
  } else {
    const secondLine = lines[1] && lines[1].length < 80 && !/@/.test(lines[1]) ? lines[1] : "";
    if (
      secondLine &&
      /\b(engineer|developer|analyst|scientist|architect|designer|manager|intern|consultant|specialist|administrator)\b/i.test(
        secondLine
      )
    ) {
      jobTitle = secondLine;
    }
  }

  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const phoneMatch = text.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/);
  const linkedinMatch = text.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s)]+/i);
  const githubMatch = text.match(/https?:\/\/(?:www\.)?github\.com\/[^\s)]+/i);
  const locationMatch = text.match(
    /\b(Bengaluru|Bangalore|Hyderabad|Pune|Mumbai|Delhi|Noida|Gurgaon|Gurugram|Chennai|Kolkata|India|San Francisco,\s*CA|New York,\s*NY|Austin,\s*TX|Seattle,\s*WA|London|Berlin|Toronto)\b/i
  );

  const summaryMatch = text.match(
    /(?:summary|about me|profile|objective)\s*[:\n]+([\s\S]{20,650}?)(?=\n(?:experience|work|skills|technical\s+skills|education|projects|certifications)\b|$)/i
  );
  const skillsMatch = text.match(
    /(?:technical\s+skills|skills|tech\s+stack|core\s+competencies)\s*[:\n]+([\s\S]{5,500}?)(?=\n(?:experience|work|education|projects|certifications|achievements)\b|$)/i
  );
  const sectionSkills = skillsMatch
    ? skillsMatch[1]
        .split(/[,|\n•]/)
        .map((s) => s.replace(/^[^:]+:/, "").trim())
        .filter((s) => s.length >= 2 && s.length <= 40)
        .slice(0, 25)
    : [];

  const combinedSkills = extractSkillsFromCorpus(text, sectionSkills).slice(0, 30);

  return {
    fullName,
    jobTitle,
    email: emailMatch?.[0] || null,
    phone: phoneMatch?.[0] || null,
    linkedin: linkedinMatch?.[0] || null,
    github: githubMatch?.[0] || null,
    location: locationMatch?.[1] || null,
    summary: summaryMatch?.[1]?.trim() || null,
    skills: combinedSkills,
  };
}

// List resumes
router.get("/", async (req, res, next) => {
  try {
    const userId = String(res.locals.user.id);
    const list = await db
      .select()
      .from(resumes)
      .where(and(eq(resumes.userId, userId), isNull(resumes.deletedAt)))
      .orderBy(desc(resumes.updatedAt));
    res.json({ resumes: list });
  } catch (err) {
    next(err);
  }
});

// Create blank or sample resume
router.post("/", async (req, res, next) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(1).max(255),
      targetRole: z.string().max(255).optional(),
      template: z.string().max(100).optional(),
      experienceLevel: z.enum(["fresher", "entry", "experienced", "senior"]).optional(),
      seedSample: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "Resume name is required." });
      return;
    }

    const userId = String(res.locals.user.id);
    const [created] = await db
      .insert(resumes)
      .values({
        userId,
        name: parsed.data.name,
        targetRole: parsed.data.targetRole || (parsed.data.seedSample ? "Full-Stack Software Engineer" : null),
        template: parsed.data.template || "modern",
        experienceLevel: parsed.data.experienceLevel || "entry",
        professionalSummary: parsed.data.seedSample
          ? "Software Engineer with experience in web development, building REST APIs and modern React interfaces."
          : null,
        sectionOrder: ["personal", "summary", "experience", "education", "skills", "projects"],
      })
      .returning();

    if (parsed.data.seedSample) {
      await db.insert(personalInformation).values({
        resumeId: created.id,
        fullName: res.locals.user.fullName || "Alex Rivera",
        professionalTitle: "Full-Stack Software Engineer",
        email: res.locals.user.email || "alex@example.com",
        phone: "+1 (555) 234-5678",
        location: "San Francisco, CA",
        linkedin: "https://linkedin.com/in/alexrivera",
        github: "https://github.com/alexrivera",
      });
      await db.insert(experiences).values({
        resumeId: created.id,
        jobTitle: "Software Engineer",
        company: "Acme Cloud Systems",
        location: "Remote",
        startDate: new Date("2024-01-01"),
        currentlyWorking: true,
        description: "Was responsible for building customer APIs and React dashboards.\nWorked on PostgreSQL query tuning and CI pipelines.",
        bulletPoints: [
          "Was responsible for building customer APIs and React dashboards.",
          "Worked on PostgreSQL query tuning and CI pipelines.",
        ],
        employmentType: "Full-time",
        displayOrder: 0,
      });
      await db.insert(education).values({
        resumeId: created.id,
        degree: "B.S. in Computer Science",
        institution: "State University",
        startDate: new Date("2019-09-01"),
        endDate: new Date("2023-05-01"),
        displayOrder: 0,
      });
      await db.insert(skills).values([
        { resumeId: created.id, name: "JavaScript", category: "languages", displayOrder: 0 },
        { resumeId: created.id, name: "React", category: "frontend", displayOrder: 1 },
        { resumeId: created.id, name: "Node.js", category: "backend", displayOrder: 2 },
        { resumeId: created.id, name: "PostgreSQL", category: "database", displayOrder: 3 },
      ]);
      await db.insert(projects).values([
        {
          resumeId: created.id,
          name: "TaskFlow Analytics",
          technologies: "React, Node.js, PostgreSQL",
          description: "Built an interactive sprint dashboard with real-time metrics.",
          bulletPoints: ["Built an interactive sprint dashboard with real-time metrics."],
          displayOrder: 0,
        },
        {
          resumeId: created.id,
          name: "Legacy PHP Blog (2019)",
          technologies: "PHP, HTML",
          description: "Simple static personal blog built during college.",
          bulletPoints: ["Simple static personal blog built during college."],
          displayOrder: 1,
        },
      ]);
    }

    const snapshot = await getResumeSnapshot(created.id);
    if (snapshot) {
      await db.insert(resumeVersions).values({
        resumeId: created.id,
        versionNumber: 1,
        label: "Original resume",
        changeDescription: "Initial resume version.",
        snapshot: JSON.stringify({ snapshot, builder: snapshotToBuilderResume(snapshot) }),
        createdBy: userId,
      });
    }

    const builder = snapshot ? snapshotToBuilderResume(snapshot) : null;
    res.status(201).json({ resume: created, builder });
  } catch (err) {
    next(err);
  }
});

// Upload PDF or DOCX resume and parse into structured builder data
router.post("/upload", upload.single("file"), async (req, res, next) => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "A PDF or DOCX file is required." });
      return;
    }

    const lowerName = file.originalname.toLowerCase();
    let extractedText = "";

    if (lowerName.endsWith(".pdf")) {
      const parser = new PDFParse({ data: file.buffer });
      const parsed = await parser.getText();
      await parser.destroy().catch(() => undefined);
      extractedText = (parsed.text || "").trim();
    } else if (lowerName.endsWith(".docx")) {
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      extractedText = (result.value || "").trim();
    } else {
      res.status(400).json({ error: "INVALID_FILE", message: "Only .pdf and .docx files are supported." });
      return;
    }

    if (!extractedText) {
      res.status(422).json({ error: "EMPTY_DOCUMENT", message: "Could not extract selectable text from the uploaded resume." });
      return;
    }

    const userId = String(res.locals.user.id);
    const parsedInfo = parseExtractedResumeText(extractedText);

    const [created] = await db
      .insert(resumes)
      .values({
        userId,
        name: `${parsedInfo.fullName} - Resume`,
        targetRole: parsedInfo.jobTitle,
        template: "modern",
        experienceLevel: "entry",
        professionalSummary: parsedInfo.summary,
        sectionOrder: ["personal", "summary", "experience", "education", "skills", "projects"],
      })
      .returning();

    await db.insert(personalInformation).values({
      resumeId: created.id,
      fullName: parsedInfo.fullName,
      professionalTitle: parsedInfo.jobTitle,
      email: parsedInfo.email,
      phone: parsedInfo.phone,
      location: parsedInfo.location,
      linkedin: parsedInfo.linkedin,
      github: parsedInfo.github,
    });

    if (parsedInfo.skills.length > 0) {
      await db.insert(skills).values(
        parsedInfo.skills.map((name, idx) => ({
          resumeId: created.id,
          name,
          category: inferSkillCategoryFromName(name),
          displayOrder: idx,
        }))
      );
    }

    await db.insert(resumeUploads).values({
      resumeId: created.id,
      originalName: file.originalname,
      mimeType: file.mimetype || "application/pdf",
      fileSize: file.size,
      status: "complete",
      extractedText,
    });

    const snapshot = await getResumeSnapshot(created.id);
    if (snapshot) {
      await db.insert(resumeVersions).values({
        resumeId: created.id,
        versionNumber: 1,
        label: "Uploaded resume (Original)",
        changeDescription: `Parsed from ${file.originalname}`,
        snapshot: JSON.stringify({ snapshot, builder: snapshotToBuilderResume(snapshot) }),
        createdBy: userId,
      });
    }

    res.status(201).json({
      resume: created,
      builder: snapshot ? snapshotToBuilderResume(snapshot) : null,
      extractedCharacterCount: extractedText.length,
    });
  } catch (err) {
    next(err);
  }
});

// Extract text from uploaded JD file (.pdf or .txt/.md)
router.post("/extract-jd-file", upload.single("file"), async (req, res, next) => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "JD file is required." });
      return;
    }
    const lower = file.originalname.toLowerCase();
    let text = "";
    if (lower.endsWith(".pdf")) {
      const parser = new PDFParse({ data: file.buffer });
      const parsed = await parser.getText();
      await parser.destroy().catch(() => undefined);
      text = (parsed.text || "").trim();
    } else {
      text = file.buffer.toString("utf8").trim();
    }
    res.json({ text, title: file.originalname.replace(/\.[^.]+$/, "") });
  } catch (err) {
    next(err);
  }
});

// Get full resume snapshot + builder payload
router.get("/:id", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const snapshot = await getResumeSnapshot(resumeId);
    if (!snapshot) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    res.json({
      ...snapshot,
      builder: snapshotToBuilderResume(snapshot),
    });
  } catch (err) {
    next(err);
  }
});

// Update top-level resume metadata / theme / template / order
router.put("/:id", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }

    const updateSchema = z.object({
      name: z.string().min(1).max(255).optional(),
      targetRole: z.string().max(255).nullable().optional(),
      template: z.string().max(100).optional(),
      accentColor: z.string().max(20).optional(),
      headingFont: z.string().max(80).optional(),
      bodyFont: z.string().max(80).optional(),
      sectionOrder: z.array(z.string()).optional(),
      hiddenSections: z.array(z.string()).optional(),
      sectionTitles: z.record(z.string(), z.string()).optional(),
      theme: z.record(z.string(), z.unknown()).optional(),
      customSections: z.array(z.any()).optional(),
      languages: z.array(z.object({ id: z.string().optional(), language: z.string(), proficiency: z.string().optional() })).optional(),
    });
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "VALIDATION_ERROR", issues: parsed.error.issues });
      return;
    }

    const { languages, ...rest } = parsed.data;
    let nextCanonical = owned.canonicalResume && typeof owned.canonicalResume === "object"
      ? { ...(owned.canonicalResume as Record<string, unknown>) }
      : {};
    if (languages !== undefined) {
      nextCanonical = { ...nextCanonical, languages };
    }

    const [updated] = await db
      .update(resumes)
      .set({
        ...rest,
        canonicalResume: nextCanonical,
        updatedAt: nextMonotonicTimestamp(owned.updatedAt),
      })
      .where(eq(resumes.id, resumeId))
      .returning();

    res.json({ resume: updated });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    await db.update(resumes).set({ deletedAt: new Date() }).where(eq(resumes.id, resumeId));
    res.json({ message: "Resume deleted.", resumeId });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/personal", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const clean = {
      fullName: req.body?.fullName || null,
      professionalTitle: req.body?.professionalTitle || null,
      email: req.body?.email || null,
      phone: req.body?.phone || null,
      location: req.body?.location || null,
      linkedin: req.body?.linkedin || null,
      github: req.body?.github || null,
      portfolio: req.body?.portfolio || null,
    };
    const [personal] = await db
      .insert(personalInformation)
      .values({ resumeId, ...clean, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: personalInformation.resumeId,
        set: { ...clean, updatedAt: new Date() },
      })
      .returning();
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ personal });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/summary", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const summary = typeof req.body?.professionalSummary === "string" ? req.body.professionalSummary : null;
    await db
      .update(resumes)
      .set({ professionalSummary: summary, updatedAt: nextMonotonicTimestamp(owned.updatedAt) })
      .where(eq(resumes.id, resumeId));
    res.json({ professionalSummary: summary });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/custom-sections", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const customSections = Array.isArray(req.body?.customSections) ? req.body.customSections : [];
    await db
      .update(resumes)
      .set({ customSections, updatedAt: nextMonotonicTimestamp(owned.updatedAt) })
      .where(eq(resumes.id, resumeId));
    res.json({ customSections });
  } catch (err) {
    next(err);
  }
});

router.get("/:id/skills", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    if (!(await getOwnedResumeRow(resumeId, String(res.locals.user.id)))) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const rows = await db.select().from(skills).where(eq(skills.resumeId, resumeId));
    res.json({ skills: rows });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/skills", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [skill] = await db
      .insert(skills)
      .values({
        resumeId,
        name: String(req.body?.name || "").trim(),
        category: normalizeSkillCategory(req.body?.category),
      })
      .returning();
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.status(201).json({ skill });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/skills/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [skill] = await db
      .update(skills)
      .set({
        name: req.body?.name,
        category: req.body?.category ? normalizeSkillCategory(req.body.category) : undefined,
        updatedAt: new Date(),
      })
      .where(and(eq(skills.id, String(req.params.entryId)), eq(skills.resumeId, resumeId)))
      .returning();
    if (skill) await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ skill });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id/skills/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    await db.delete(skills).where(and(eq(skills.id, String(req.params.entryId)), eq(skills.resumeId, resumeId)));
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/experiences", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const bullets = Array.isArray(req.body?.bulletPoints) ? req.body.bulletPoints : [];
    const [experience] = await db
      .insert(experiences)
      .values({
        resumeId,
        jobTitle: String(req.body?.jobTitle || "Role"),
        company: String(req.body?.company || "Company"),
        location: req.body?.location || null,
        startDate: optionalDate(req.body?.startDate),
        endDate: optionalDate(req.body?.endDate),
        currentlyWorking: Boolean(req.body?.currentlyWorking),
        description: req.body?.description || bullets.join("\n") || null,
        bulletPoints: bullets,
        employmentType: req.body?.employmentType || "Full-time",
      })
      .returning();
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.status(201).json({ experience });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/experiences/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const bullets = Array.isArray(req.body?.bulletPoints) ? req.body.bulletPoints : undefined;
    const [experience] = await db
      .update(experiences)
      .set({
        jobTitle: req.body?.jobTitle,
        company: req.body?.company,
        location: req.body?.location ?? null,
        startDate: optionalDate(req.body?.startDate),
        endDate: optionalDate(req.body?.endDate),
        currentlyWorking: Boolean(req.body?.currentlyWorking),
        description: req.body?.description ?? (bullets ? bullets.join("\n") : null),
        ...(bullets !== undefined ? { bulletPoints: bullets } : {}),
        employmentType: req.body?.employmentType,
        updatedAt: new Date(),
      })
      .where(and(eq(experiences.id, String(req.params.entryId)), eq(experiences.resumeId, resumeId)))
      .returning();
    if (experience) await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ experience });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id/experiences/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    await db.delete(experiences).where(and(eq(experiences.id, String(req.params.entryId)), eq(experiences.resumeId, resumeId)));
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/education", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [entry] = await db
      .insert(education)
      .values({
        resumeId,
        degree: String(req.body?.degree || "Degree"),
        fieldOfStudy: req.body?.fieldOfStudy || null,
        institution: String(req.body?.institution || "Institution"),
        startDate: optionalDate(req.body?.startDate),
        endDate: optionalDate(req.body?.endDate),
        honors: req.body?.honors || null,
      })
      .returning();
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.status(201).json({ education: entry });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/education/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [entry] = await db
      .update(education)
      .set({
        degree: req.body?.degree,
        fieldOfStudy: req.body?.fieldOfStudy ?? null,
        institution: req.body?.institution,
        startDate: optionalDate(req.body?.startDate),
        endDate: optionalDate(req.body?.endDate),
        honors: req.body?.honors ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(education.id, String(req.params.entryId)), eq(education.resumeId, resumeId)))
      .returning();
    if (entry) await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ education: entry });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id/education/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    await db.delete(education).where(and(eq(education.id, String(req.params.entryId)), eq(education.resumeId, resumeId)));
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/projects", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const bullets = Array.isArray(req.body?.bulletPoints) ? req.body.bulletPoints : [];
    const [project] = await db
      .insert(projects)
      .values({
        resumeId,
        name: String(req.body?.name || "Project"),
        description: req.body?.description || bullets.join("\n") || null,
        technologies: req.body?.technologies || null,
        bulletPoints: bullets,
        projectUrl: req.body?.projectUrl || null,
      })
      .returning();
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.status(201).json({ project });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/projects/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const bullets = Array.isArray(req.body?.bulletPoints) ? req.body.bulletPoints : undefined;
    const [project] = await db
      .update(projects)
      .set({
        name: req.body?.name,
        description: req.body?.description ?? (bullets ? bullets.join("\n") : null),
        technologies: req.body?.technologies ?? null,
        ...(bullets !== undefined ? { bulletPoints: bullets } : {}),
        projectUrl: req.body?.projectUrl ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, String(req.params.entryId)), eq(projects.resumeId, resumeId)))
      .returning();
    if (project) await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ project });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id/projects/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    await db.delete(projects).where(and(eq(projects.id, String(req.params.entryId)), eq(projects.resumeId, resumeId)));
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/certifications", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [certification] = await db
      .insert(certifications)
      .values({
        resumeId,
        name: String(req.body?.name || "Certification"),
        issuer: req.body?.issuer || null,
        issueDate: optionalDate(req.body?.issueDate),
        credentialUrl: req.body?.credentialUrl || null,
      })
      .returning();
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.status(201).json({ certification });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/certifications/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [certification] = await db
      .update(certifications)
      .set({
        name: req.body?.name,
        issuer: req.body?.issuer ?? null,
        issueDate: optionalDate(req.body?.issueDate),
        credentialUrl: req.body?.credentialUrl ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(certifications.id, String(req.params.entryId)), eq(certifications.resumeId, resumeId)))
      .returning();
    if (certification) await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ certification });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id/certifications/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    await db.delete(certifications).where(and(eq(certifications.id, String(req.params.entryId)), eq(certifications.resumeId, resumeId)));
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/achievements", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [achievement] = await db
      .insert(achievements)
      .values({
        resumeId,
        type: String(req.body?.type || "other"),
        title: String(req.body?.title || "Achievement"),
        description: req.body?.description || null,
        achievementDate: optionalDate(req.body?.achievementDate),
      })
      .returning();
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.status(201).json({ achievement });
  } catch (err) {
    next(err);
  }
});

router.put("/:id/achievements/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    const [achievement] = await db
      .update(achievements)
      .set({
        title: req.body?.title,
        description: req.body?.description ?? null,
        achievementDate: optionalDate(req.body?.achievementDate),
        updatedAt: new Date(),
      })
      .where(and(eq(achievements.id, String(req.params.entryId)), eq(achievements.resumeId, resumeId)))
      .returning();
    if (achievement) await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ achievement });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id/achievements/:entryId", async (req, res, next) => {
  try {
    const resumeId = String(req.params.id);
    const owned = await getOwnedResumeRow(resumeId, String(res.locals.user.id));
    if (!owned) {
      res.status(404).json({ error: "NOT_FOUND", message: "Resume not found." });
      return;
    }
    await db.delete(achievements).where(and(eq(achievements.id, String(req.params.entryId)), eq(achievements.resumeId, resumeId)));
    await touchResumeUpdatedAt(resumeId, owned.updatedAt);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Mount AI Assistant & Version History routes
router.use("/", aiAssistantRouter);

export default router;
