import jwt from "jsonwebtoken";
import { env } from "@/config/env";

export interface AccessTokenClaims {
  sub: string;
  jti: string;
  typ: "access";
}

export function signAccessToken(payload: { sub: string; jti: string }): string {
  return jwt.sign({ sub: payload.sub, jti: payload.jti, typ: "access" }, env.jwtSecret, {
    expiresIn: "20m",
  });
}

export function verifyAccessToken(token: string): AccessTokenClaims | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret) as Partial<AccessTokenClaims>;
    if (!decoded || decoded.typ !== "access" || !decoded.sub || !decoded.jti) {
      return null;
    }
    return { sub: decoded.sub, jti: decoded.jti, typ: "access" };
  } catch {
    return null;
  }
}
