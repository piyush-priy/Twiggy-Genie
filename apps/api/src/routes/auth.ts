import { randomUUID } from "node:crypto";
import { Router } from "express";
import { and, avg, eq, gt, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { z } from "zod";
import { city, diet, orderPreviews, restaurants, sessions, users } from "../db/schema.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { authenticate, createAccount, hashPassword, issueSession, profileColumns, tokenHash } from "../services/auth.js";
import { lockCart, saveCart, summarize } from "../services/cart.js";
import { CommerceError, tighten } from "../services/commerce.js";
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

export function authRoutes(db: PostgresJsDatabase, enableEvaluation: boolean) {
  const router = Router();
  const protectedRoute = requireAuth(db);
  async function cityCentre(cityName: typeof city.enumValues[number]) {
    const [centre] = await db.select({ lat: avg(restaurants.lat), lng: avg(restaurants.lng) })
      .from(restaurants).where(eq(restaurants.city, cityName));
    if (centre?.lat == null || centre.lng == null) return null;
    return { lat: Number(centre.lat), lng: Number(centre.lng) };
  }

  // With no device pin, use the catalogue centre only for travel estimates.
  // Partial or invalid pins still go through the normal validation checks.
  async function withLocation(body: unknown) {
    const location = profile.pick({city:true, address:true}).strip().safeParse(body);
    if (!location.success || !body || typeof body !== "object" || "lat" in body || "lng" in body) return body;
    const pin = await cityCentre(location.data.city);
    return pin && { ...body, ...pin };
  }
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post("/auth/signup", async (req, res) => {
    const body = await withLocation(req.body);
    if (body === null) return void res.status(503).json({error:"CATALOGUE_UNAVAILABLE"});
    const { password, ...input } = signup.parse(body);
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

  function temporaryAccount(kind: "guest" | "eval"): import("express").RequestHandler {
    return async (req, res) => {
      const input = evaluation.parse(req.body);
      const centre = await cityCentre(input.city);
      if (!centre) {
        res.status(503).json({ error: "CATALOGUE_UNAVAILABLE" });
        return;
      }
      const account = await createAccount(db, {
        ...input,
        email: `${kind}-${randomUUID()}@example.invalid`,
        address: `${input.city} city centre`,
        ...centre,
      }, kind === "eval");
      if (!account) throw new Error("Temporary account creation failed");
      res.status(201).json({ token: account.token });
    };
  }
  router.post("/auth/guest", temporaryAccount("guest"));
  if (enableEvaluation) router.post("/eval/token", temporaryAccount("eval"));

  router.post("/auth/claim-cart", protectedRoute, async (req, res) => {
    if (req.accountType !== "registered") {
      res.status(403).json({ error: "SIGN_IN_REQUIRED" });
      return;
    }
    const guestToken = z.string().regex(/^twg_[\w-]{43}$/).parse(req.body?.guest_token);
    const outcome = await db.transaction(async tx => {
      const [source] = await tx.select({ id: sessions.id, userId: users.id })
        .from(sessions).innerJoin(users, eq(users.id, sessions.user_id))
        .where(and(eq(sessions.token_hash, tokenHash(guestToken)), isNull(users.password_hash),
          isNull(sessions.revoked_at), gt(sessions.expires_at, sql`now()`))).for("update");
      if (!source) return "empty";
      const guest = await lockCart(tx, source.userId);
      await tx.update(sessions).set({ revoked_at: sql`now()` }).where(eq(sessions.id, source.id));
      if (!guest.quantities.size) return "empty";
      const account = await lockCart(tx, req.user!.id);
      if (account.quantities.size) return "existing";
      account.quantities = new Map(guest.quantities);
      account.limits = tighten(guest.limits, { diet: guest.user.diet, exclude_allergens: guest.user.allergens });
      // Recompute eligibility and ETA at the registered address before moving any items.
      const summary = await summarize(tx, account, true);
      await saveCart(tx, account, summary.restaurant!.id);
      guest.quantities.clear();
      await saveCart(tx, guest, null);
      return "moved";
    }).catch(error => {
      if (error instanceof CommerceError) return "incompatible";
      throw error;
    });
    res.json({ outcome });
  });

  router.get("/me", protectedRoute, (req, res) => {
    res.json({ ...req.user, account_type: req.accountType });
  });

  router.patch("/me", protectedRoute, async (req, res) => {
    const body = await withLocation(req.body);
    if (body === null) return void res.status(503).json({error:"CATALOGUE_UNAVAILABLE"});
    const input = changes.parse(body);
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
