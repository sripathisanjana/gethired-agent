import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

function findRoot(): string {
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))];
  for (const start of starts) {
    let dir = start;
    for (let depth = 0; depth < 4; depth += 1) {
      if (existsSync(path.join(dir, "package.json")) && existsSync(path.join(dir, "src"))) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return process.cwd();
}

const backendRoot = findRoot();
const nodeEnv = process.env.NODE_ENV ?? "development";
if (nodeEnv !== "test") {
  dotenv.config({ path: path.join(backendRoot, ".env"), override: true });
}

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (secret) return secret;
  if (nodeEnv === "production") {
    throw new Error("JWT_SECRET is required in production.");
  }
  return "dev-only-gethired-secret-change-me";
}

export const env = {
  nodeEnv,
  port: Number(process.env.API_PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL?.trim() || "",
  usePglite:
    process.env.USE_PGLITE === "true" ||
    nodeEnv === "test" ||
    !process.env.DATABASE_URL?.trim(),
  pgliteDir: process.env.PGLITE_DIR?.trim() || path.join(backendRoot, ".pglite"),
  jwtSecret: jwtSecret(),
  frontendUrl: process.env.FRONTEND_URL?.trim() || "http://localhost:3000",
  aiProvider: (process.env.AI_PROVIDER?.trim().toLowerCase() || "auto") as
    | "google"
    | "gemini"
    | "openai"
    | "groq"
    | "auto",
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.AI_PROVIDER_API_KEY?.trim() || "",
  geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.6-flash",
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() || "",
  openaiModel: process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
  groqApiKey: process.env.GROQ_API_KEY?.trim() || "",
  groqModel: process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b",
  aiMaxToolSteps: Math.min(12, Math.max(1, Number(process.env.AI_MAX_TOOL_STEPS ?? 8) || 8)),
  serpapiApiKey: process.env.SERPAPI_API_KEY?.trim() || "",
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000),
  rateLimitGeneralMax: Number(process.env.RATE_LIMIT_GENERAL_MAX ?? 1000),
  rateLimitAuthWindowMs: Number(process.env.RATE_LIMIT_AUTH_WINDOW_MS ?? 15 * 60_000),
  rateLimitAuthMax: Number(process.env.RATE_LIMIT_AUTH_MAX ?? (nodeEnv === "production" ? 15 : 100)),
  rateLimitAiWindowMs: Number(process.env.RATE_LIMIT_AI_WINDOW_MS ?? 60_000),
  rateLimitAiMax: Number(process.env.RATE_LIMIT_AI_MAX ?? (nodeEnv === "production" ? 30 : 100)),
};
