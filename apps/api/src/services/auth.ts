import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { eq, getTableColumns, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sessions, users } from "../db/schema.js";

const { password_hash: _privateHash, ...profileColumns } = getTableColumns(users);
export { profileColumns };
export type Profile = Omit<typeof users.$inferSelect, "password_hash">;

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt);
  return `scrypt-v1:${salt}:${key.toString("hex")}`;
}

export async function authenticate(db: PostgresJsDatabase, email: string, password: string) {
  const [account] = await db.select().from(users).where(eq(users.email, email));
  const [version, salt, stored] = account?.password_hash?.split(":") ?? [];
  // Perform the same expensive step for unknown emails and evaluation accounts.
  const key = await derive(password, salt ?? "0".repeat(32));
  if (!account || version !== "scrypt-v1" || !stored) return null;
  const expected = Buffer.from(stored, "hex");
  if (key.length !== expected.length || !timingSafeEqual(key, expected)) return null;
  const { password_hash, ...user } = account;
  return user;
}

export function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function issueSession(db: PostgresJsDatabase, userId: string, evaluation = false) {
  // The entire token, including the evaluation marker, is authenticated by the stored hash.
  const token = (evaluation ? "twg_eval_" : "twg_") + randomBytes(32).toString("base64url");
  await db.insert(sessions).values({
    user_id: userId,
    token_hash: tokenHash(token),
    expires_at: sql`now() + interval '24 hours'`,
  });
  return token;
}

export function createAccount(db: PostgresJsDatabase, values: typeof users.$inferInsert, evaluation = false) {
  return db.transaction(async tx => {
    const [user] = await tx.insert(users).values(values)
      .onConflictDoNothing({ target: users.email }).returning(profileColumns);
    if (!user) return null;
    const token = await issueSession(tx, user.id, evaluation);
    return { user, token };
  });
}
