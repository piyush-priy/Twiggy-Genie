import { randomUUID } from "node:crypto";
import { Router } from "express";
import { and, avg, eq, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { z } from "zod";
import { city, diet, orderPreviews, restaurants, sessions, users } from "../db/schema.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { authenticate, createAccount, hashPassword, issueSession, profileColumns } from "../services/auth.js";
import { normalizeAllergens } from "../services/guardrails.js";

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(256),
}).strict();

const evaluation = z.object({
  city: z.enum(city.enumValues),
  diet: z.enum(diet.enumValues),
  allergens: z.array(z.string().trim().min(1).max(80)).max(50).transform(normalizeAllergens).default([]),
  budget: z.number().int().min(0).max(2147483647).default(500),
}).strict();

const profile = evaluation.extend({
  address: z.string().trim().min(1).max(500),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
const signup = profile.merge(credentials);
const changes = profile.partial().refine(input => Object.keys(input).length > 0, "Empty update")
  .refine(input => {
    const locationChanged = input.address !== undefined || input.city !== undefined
      || input.lat !== undefined || input.lng !== undefined;
    return !locationChanged || (input.lat !== undefined && input.lng !== undefined
      && (input.city === undefined || input.address !== undefined));
  }, "Provide both coordinates for location changes and an address for city changes");

export function authRoutes(db: PostgresJsDatabase) {
  const router = Router();
  const protectedRoute = requireAuth(db);
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post("/auth/signup", async (req, res) => {
    const { password, ...input } = signup.parse(req.body);
    const account = await createAccount(db, { ...input, password_hash: await hashPassword(password) });
    if (!account) {
      res.status(409).json({ error: "EMAIL_IN_USE" });
      return;
    }
    res.status(201).json(account);
  });

  router.post("/auth/login", async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const user = await authenticate(db, email, password);
    if (!user) {
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
    res.json({ user, token: await issueSession(db, user.id) });
  });

  router.post("/eval/token", async (req, res) => {
    const input = evaluation.parse(req.body);
    const [centre] = await db.select({ lat: avg(restaurants.lat), lng: avg(restaurants.lng) })
      .from(restaurants).where(eq(restaurants.city, input.city));
    if (!centre || centre.lat == null || centre.lng == null) {
      res.status(503).json({ error: "CATALOGUE_UNAVAILABLE" });
      return;
    }
    const account = await createAccount(db, {
      ...input,
      email: `eval-${randomUUID()}@example.invalid`,
      address: `${input.city} city centre`,
      lat: Number(centre.lat),
      lng: Number(centre.lng),
    });
    if (!account) throw new Error("Evaluation account creation failed");
    res.status(201).json({ token: account.token });
  });

  router.get("/me", protectedRoute, (req, res) => {
    res.json(req.user);
  });

  router.patch("/me", protectedRoute, async (req, res) => {
    const input = changes.parse(req.body);
    const userId = req.user!.id;
    const profile = await db.transaction(async tx => {
      const [updated] = await tx.update(users)
        .set({ ...input, profile_version: sql`${users.profile_version} + 1` })
        .where(eq(users.id, userId)).returning(profileColumns);
      await tx.update(orderPreviews).set({ invalidated_at: sql`now()` })
        .where(and(eq(orderPreviews.user_id, userId), isNull(orderPreviews.used_at),
          isNull(orderPreviews.invalidated_at)));
      return updated;
    });
    res.json(profile);
  });

  router.post("/auth/logout", protectedRoute, async (req, res) => {
    await db.update(sessions).set({ revoked_at: sql`now()` }).where(eq(sessions.id, req.sessionId!));
    res.sendStatus(204);
  });
  return router;
}
