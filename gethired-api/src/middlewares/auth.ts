import type { RequestHandler } from "express";
import { getCurrentUserFromToken } from "@/lib/auth/session";

export function readAccessToken(req: { headers: { authorization?: string } }): string | undefined {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length).trim();
  return undefined;
}

export const requireAuth: RequestHandler = async (req, res, next) => {
  try {
    const user = await getCurrentUserFromToken(readAccessToken(req));
    if (!user) {
      res.status(401).json({
        error: "UNAUTHORIZED",
        message: "You must be logged in.",
      });
      return;
    }
    res.locals.user = user;
    next();
  } catch (error) {
    next(error);
  }
};
