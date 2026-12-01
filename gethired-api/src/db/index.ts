import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import postgres from "postgres";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
  closeSync,
} from "node:fs";
import path from "node:path";
import { env } from "@/config/env";
import * as schema from "./schema";

type PgDb = ReturnType<typeof drizzlePostgres<typeof schema>>;

let pgClient: ReturnType<typeof postgres> | null = null;
let pgliteClient: PGlite | null = null;
let dbInstance: PgDb | null = null;
let lockPathHeld: string | null = null;

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === "EPERM";
  }
}

async function acquirePgliteLock(pgliteDir: string): Promise<void> {
  const parentDir = path.dirname(pgliteDir);
  mkdirSync(parentDir, { recursive: true });
  const lockFile = `${pgliteDir}.lock`;
  const deadline = Date.now() + 6000;

  while (true) {
    try {
      const fd = openSync(lockFile, "wx");
      try {
        writeSync(fd, String(process.pid));
      } finally {
        closeSync(fd);
      }
      lockPathHeld = lockFile;
      return;
    } catch (err: any) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const raw = readFileSync(lockFile, "utf8").trim();
        const holderPid = Number(raw);
        if (!isPidAlive(holderPid)) {
          unlinkSync(lockFile);
          continue;
        }
      } catch {
        // Lock disappeared or unreadable; retry acquisition
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for PGlite lock (${lockFile}).`);
      }
      await new Promise((r) => setTimeout(r, 75));
    }
  }
}

function releasePgliteLock(): void {
  if (!lockPathHeld) return;
  try {
    if (existsSync(lockPathHeld)) {
      const holder = Number(readFileSync(lockPathHeld, "utf8").trim());
      if (holder === process.pid) {
        unlinkSync(lockPathHeld);
      }
    }
  } catch {
    // ignore cleanup error
  } finally {
    lockPathHeld = null;
  }
}

function removeStalePostmasterPid(pgliteDir: string): void {
  const pidFile = path.join(pgliteDir, "postmaster.pid");
  if (existsSync(pidFile)) {
    try {
      unlinkSync(pidFile);
    } catch {
      // ignore
    }
  }
}

export async function prepareDatabase(): Promise<void> {
  if (dbInstance) return;
  if (env.usePglite && env.nodeEnv !== "test") {
    await acquirePgliteLock(env.pgliteDir);
    mkdirSync(env.pgliteDir, { recursive: true });
    removeStalePostmasterPid(env.pgliteDir);

    try {
      const client = new PGlite(env.pgliteDir);
      await client.query("SELECT 1");
      pgliteClient = client;
      dbInstance = drizzlePglite(client, { schema }) as unknown as PgDb;
      return;
    } catch (err) {
      const backupDir = `${env.pgliteDir}.corrupt-${Date.now()}`;
      console.error(
        `[gethired-api] PGlite directory could not recover; backing up to ${backupDir} and reinitializing:`,
        err instanceof Error ? err.message : err
      );
      try {
        renameSync(env.pgliteDir, backupDir);
      } catch {
        // fallback if rename fails
      }
      mkdirSync(env.pgliteDir, { recursive: true });
      const freshClient = new PGlite(env.pgliteDir);
      await freshClient.query("SELECT 1");
      pgliteClient = freshClient;
      dbInstance = drizzlePglite(freshClient, { schema }) as unknown as PgDb;
      return;
    }
  }

  initDbSync();
}

function initDbSync(): PgDb {
  if (dbInstance) return dbInstance;
  if (env.usePglite) {
    if (env.nodeEnv === "test") {
      pgliteClient = new PGlite();
    } else {
      mkdirSync(env.pgliteDir, { recursive: true });
      removeStalePostmasterPid(env.pgliteDir);
      pgliteClient = new PGlite(env.pgliteDir);
    }
    dbInstance = drizzlePglite(pgliteClient, { schema }) as unknown as PgDb;
    return dbInstance;
  }
  pgClient = postgres(env.databaseUrl, { max: 10, onnotice: () => {} });
  dbInstance = drizzlePostgres(pgClient, { schema });
  return dbInstance;
}

export const db: PgDb = new Proxy({} as PgDb, {
  get(_target, prop, receiver) {
    const instance = initDbSync() as unknown as Record<PropertyKey, unknown>;
    const val = Reflect.get(instance, prop, receiver);
    return typeof val === "function" ? val.bind(instance) : val;
  },
});

export async function executeRawSql(query: string): Promise<void> {
  initDbSync();
  if (pgliteClient) {
    await pgliteClient.exec(query);
    return;
  }
  if (pgClient) {
    await pgClient.unsafe(query);
    return;
  }
  throw new Error("Database client not initialized");
}

export async function pingDatabase(): Promise<void> {
  initDbSync();
  if (pgliteClient) {
    await pgliteClient.query("SELECT 1");
    return;
  }
  if (pgClient) {
    await pgClient`SELECT 1`;
    return;
  }
  throw new Error("Database client not initialized");
}

export async function closeDatabase(): Promise<void> {
  try {
    if (pgliteClient) {
      await pgliteClient.close();
      pgliteClient = null;
    }
    if (pgClient) {
      await pgClient.end();
      pgClient = null;
    }
    dbInstance = null;
  } finally {
    releasePgliteLock();
  }
}
