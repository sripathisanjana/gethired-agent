import rateLimit from "express-rate-limit";
import { env } from "@/config/env";

export const generalRateLimit = rateLimit({
  windowMs: env.rateLimitWindowMs,
  limit: env.rateLimitGeneralMax,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: () => env.nodeEnv === "test",
  handler: (_req, res) => {
    res.status(429).json({
      error: "RATE_LIMIT_EXCEEDED",
      message: "Too many requests. Please try again later.",
      retryAfter: Math.ceil(env.rateLimitWindowMs / 1000),
    });
  },
});

export const authRateLimit = rateLimit({
  windowMs: env.rateLimitAuthWindowMs,
  limit: env.rateLimitAuthMax,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: () => env.nodeEnv === "test",
  skipSuccessfulRequests: true,
  handler: (_req, res) => {
    res.status(429).json({
      error: "RATE_LIMIT_EXCEEDED",
      message: "Too many authentication attempts. Please try again later.",
      retryAfter: Math.ceil(env.rateLimitAuthWindowMs / 1000),
    });
  },
});

export const aiRateLimit = rateLimit({
  windowMs: env.rateLimitAiWindowMs,
  limit: env.rateLimitAiMax,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: () => env.nodeEnv === "test" && process.env.ENABLE_RATE_LIMIT_IN_TEST !== "true",
  handler: (_req, res) => {
    res.status(429).json({
      error: "AI_RATE_LIMIT_EXCEEDED",
      message: "AI assistant rate limit reached. Please wait a moment and try again.",
      retryAfter: Math.ceil(env.rateLimitAiWindowMs / 1000),
    });
  },
});
