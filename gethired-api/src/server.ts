import type { Server } from "node:http";
import { env } from "@/config/env";
import { ensureDatabase } from "@/db/ensure-schema";
import { closeDatabase } from "@/db";
import { app } from "./app";

async function start() {
  // Acquire TCP port BEFORE initializing embedded PGlite so a duplicate process cannot corrupt .pglite WAL
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(env.port, () => resolve(s));
    s.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        console.error(
          `[gethired-api] ERROR: Port ${env.port} is already in use by another process. ` +
            `Stop the other API server or set a different API_PORT in gethired-api/.env (and matching BACKEND_URL in gethired-web/.env.local).`
        );
      } else {
        console.error("[gethired-api] Server listen error:", err.message);
      }
      reject(err);
    });
  });

  server.requestTimeout = 300_000;
  server.headersTimeout = 310_000;
  server.timeout = 300_000;

  await ensureDatabase();
  console.log(`[gethired-api] listening on http://127.0.0.1:${env.port} (pglite=${env.usePglite})`);

  const shutdown = async () => {
    server.close(async () => {
      await closeDatabase().catch(() => undefined);
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch(async (err) => {
  console.error("[gethired-api] fatal startup error:", err instanceof Error ? err.message : err);
  await closeDatabase().catch(() => undefined);
  process.exit(1);
});
