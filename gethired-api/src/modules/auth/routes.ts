import { Router } from "express";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  createSession,
  deleteSessionByRefreshToken,
  deleteSessionByToken,
  refreshSession,
} from "@/lib/auth/session";
import { readAccessToken, requireAuth } from "@/middlewares/auth";
import { authRateLimit } from "@/middlewares/rate-limit";

const router = Router();

const signupSchema = z
  .object({
    fullName: z.string().trim().min(1).max(255),
    email: z.string().trim().email().max(255),
    password: z.string().min(8).max(200),
    confirmPassword: z.string().min(8).max(200).optional(),
  })
  .refine((d) => !d.confirmPassword || d.password === d.confirmPassword, {
    message: "Passwords do not match.",
  });

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

router.get("/session", requireAuth, (_req, res) => {
  res.json({ user: res.locals.user });
});

router.post("/signup", authRateLimit, async (req, res, next) => {
  try {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message || "Invalid signup details." });
      return;
    }
    const email = parsed.data.email.toLowerCase();
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing) {
      res.status(409).json({ error: "EMAIL_EXISTS", message: "An account with this email already exists." });
      return;
    }
    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const [user] = await db
      .insert(users)
      .values({
        fullName: parsed.data.fullName,
        email,
        password: passwordHash,
        role: "USER",
      })
      .returning({
        id: users.id,
        fullName: users.fullName,
        email: users.email,
        imageUrl: users.imageUrl,
        role: users.role,
        createdAt: users.createdAt,
      });

    const tokens = await createSession(user.id);
    res.status(201).json({ user, ...tokens });
  } catch (err) {
    next(err);
  }
});

router.post("/login", authRateLimit, async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "Valid email and password are required." });
      return;
    }
    const email = parsed.data.email.toLowerCase();
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user || !(await bcrypt.compare(parsed.data.password, user.password))) {
      res.status(401).json({ error: "INVALID_CREDENTIALS", message: "Invalid email or password." });
      return;
    }

    const tokens = await createSession(user.id);
    res.json({
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        imageUrl: user.imageUrl,
        role: user.role,
        createdAt: user.createdAt,
      },
      ...tokens,
    });
  } catch (err) {
    next(err);
  }
});

router.post("/demo", async (_req, res, next) => {
  try {
    const email = "demo@gethired.local";
    let [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user) {
      const passwordHash = await bcrypt.hash("DemoPass123!", 10);
      const [created] = await db
        .insert(users)
        .values({
          fullName: "Alex Rivera",
          email,
          password: passwordHash,
          role: "USER",
        })
        .returning();
      user = created;
    }
    const tokens = await createSession(user.id);
    res.json({
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        imageUrl: user.imageUrl,
        role: user.role,
        createdAt: user.createdAt,
      },
      ...tokens,
    });
  } catch (err) {
    next(err);
  }
});

router.post("/refresh", async (req, res) => {
  try {
    const refreshToken = typeof req.body?.refreshToken === "string" ? req.body.refreshToken : "";
    if (!refreshToken) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "Refresh token is required." });
      return;
    }
    const tokens = await refreshSession(refreshToken);
    res.json(tokens);
  } catch (err: any) {
    res.status(err?.status || 401).json({
      error: err?.code || "INVALID_REFRESH",
      message: err?.message || "Invalid or expired refresh token.",
    });
  }
});

router.post("/logout", async (req, res, next) => {
  try {
    const accessToken = readAccessToken(req);
    const refreshToken = typeof req.body?.refreshToken === "string" ? req.body.refreshToken : "";
    if (refreshToken) await deleteSessionByRefreshToken(refreshToken);
    else if (accessToken) await deleteSessionByToken(accessToken);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
