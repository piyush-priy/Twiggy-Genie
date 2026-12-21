import type { RequestHandler } from "express";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sessions, users } from "../db/schema.js";
import { type Profile, profileColumns, tokenHash } from "../services/auth.js";

declare global {
  namespace Express {
    interface Request {
      user?: Profile;
      sessionId?: string;
    }
  }
}

export function requireAuth(db: PostgresJsDatabase): RequestHandler {
  return async (req, res, next) => {
    const token = /^Bearer (twg_[\w-]{43})$/i.exec(req.get("Authorization") ?? "")?.[1];
    if (token) {
      const [session] = await db.select({ id: sessions.id, user: profileColumns })
        .from(sessions).innerJoin(users, eq(users.id, sessions.user_id))
        .where(and(eq(sessions.token_hash, tokenHash(token)),
          isNull(sessions.revoked_at), gt(sessions.expires_at, sql`now()`)));
      if (session) {
        req.user = session.user;
        req.sessionId = session.id;
        next();
        return;
      }
    }
    res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "UNAUTHORIZED" });
  };
}
