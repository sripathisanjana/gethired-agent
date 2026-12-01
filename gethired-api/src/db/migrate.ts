import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { env } from "@/config/env";
import { ensureDatabase } from "./ensure-schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(): Promise<void> {
  if (env.usePglite || !env.databaseUrl) {
    await ensureDatabase();
    return;
  }
  const client = postgres(env.databaseUrl, { max: 1 });
  const migrationDb = drizzle(client);
  try {
    await migrate(migrationDb, { migrationsFolder: path.resolve(__dirname, "../../drizzle") });
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then(() => {
      console.log("[MIGRATE] Completed successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("[MIGRATE] Failed:", err);
      process.exit(1);
    });
}
