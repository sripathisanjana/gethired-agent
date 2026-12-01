import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { signAccessToken, verifyAccessToken } from "./jwt";

export const REFRESH_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 3;

export function hashRefreshToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export async function createSession(userId: string) {
  const jti = randomUUID();
  const refreshToken = randomBytes(48).toString("base64url");
  const refreshTokenHash = hashRefreshToken(refreshToken);
  const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

  await db.insert(sessions).values({
    userId,
    token: jti,
    refreshTokenHash,
    previousRefreshTokenHash: null,
    refreshExpiresAt,
    expiresAt: refreshExpiresAt,
  });

  const accessToken = signAccessToken({ sub: userId, jti });
  return { accessToken, refreshToken };
}

export async function getSession(accessToken: string) {
  const claims = verifyAccessToken(accessToken);
  if (!claims) return null;

  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.token, claims.jti))
    .limit(1);
  if (!session) return null;

  const deadline = session.refreshExpiresAt ?? session.expiresAt;
  if (deadline < new Date()) {
    await db.delete(sessions).where(eq(sessions.token, session.token));
    return null;
  }
  return session;
}

export async function refreshSession(rawRefreshToken: string) {
  const incomingHash = hashRefreshToken(rawRefreshToken);

  const [reused] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.previousRefreshTokenHash, incomingHash))
    .limit(1);
  if (reused) {
    await db.delete(sessions).where(eq(sessions.id, reused.id));
    const err = new Error("Refresh token reuse detected. Please sign in again.") as Error & {
      code: string;
      status: number;
    };
    err.code = "REFRESH_REUSE";
    err.status = 401;
    throw err;
  }

  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.refreshTokenHash, incomingHash))
    .limit(1);
  if (!session) {
    const err = new Error("Invalid or expired refresh token.") as Error & {
      code: string;
      status: number;
    };
    err.code = "INVALID_REFRESH";
    err.status = 401;
    throw err;
  }

  const deadline = session.refreshExpiresAt ?? session.expiresAt;
  if (deadline < new Date()) {
    await db.delete(sessions).where(eq(sessions.id, session.id));
    const err = new Error("Refresh token expired.") as Error & {
      code: string;
      status: number;
    };
    err.code = "REFRESH_EXPIRED";
    err.status = 401;
    throw err;
  }

  const newJti = randomUUID();
  const newRefresh = randomBytes(48).toString("base64url");
  const newHash = hashRefreshToken(newRefresh);

  await db
    .update(sessions)
    .set({
      token: newJti,
      previousRefreshTokenHash: session.refreshTokenHash,
      refreshTokenHash: newHash,
    })
    .where(eq(sessions.id, session.id));

  return {
    accessToken: signAccessToken({ sub: session.userId, jti: newJti }),
    refreshToken: newRefresh,
  };
}

export async function deleteSessionByRefreshToken(rawRefreshToken: string) {
  const hash = hashRefreshToken(rawRefreshToken);
  await db.delete(sessions).where(eq(sessions.refreshTokenHash, hash));
}

export async function deleteSessionByToken(accessToken: string) {
  const claims = verifyAccessToken(accessToken);
  if (!claims) return;
  await db.delete(sessions).where(eq(sessions.token, claims.jti));
}

export async function getCurrentUserFromToken(token?: string) {
  if (!token) return null;
  const session = await getSession(token);
  if (!session) return null;

  const [user] = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      imageUrl: users.imageUrl,
      role: users.role,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, session.userId))
    .limit(1);

  return user ?? null;
}
