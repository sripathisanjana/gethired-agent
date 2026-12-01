import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { env } from "@/config/env";
import { pingDatabase } from "@/db";
import { generalRateLimit } from "@/middlewares/rate-limit";
import jobSearchRouter from "@/modules/jobs/job-search.routes";
import apiRoutes from "@/routes";

export const app = express();
app.set("trust proxy", 1);

if (env.nodeEnv !== "test") {
  app.use(pinoHttp());
}
app.use(helmet());
app.use(
  cors({
    origin: env.frontendUrl,
    credentials: true,
  })
);
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(cookieParser());

app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", uptime: process.uptime() });
});

app.get("/ready", async (_req, res) => {
  try {
    await pingDatabase();
    res.status(200).json({ status: "ready", database: "connected" });
  } catch {
    res.status(503).json({ status: "unready", database: "disconnected" });
  }
});

app.use("/jobs", generalRateLimit, jobSearchRouter);
app.use("/api", generalRateLimit);
app.use("/api", apiRoutes);

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  void _next;
  if (error instanceof Error && error.name === "MulterError") {
    res.status(400).json({ error: "INVALID_FILE", message: error.message });
    return;
  }
  console.error("[API] Unhandled error:", error instanceof Error ? error.message : "unknown");
  res.status(500).json({ error: "INTERNAL_SERVER_ERROR", message: "Something went wrong. Please try again." });
});
