import { z } from "zod";
import { eq, getTableColumns } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { diet, restaurants, users } from "../db/schema.js";
import { profileColumns, type Profile } from "./auth.js";
import { normalizeAllergens } from "./guardrails.js";

export type Database = PostgresJsDatabase;
const { description, ...publicRestaurant } = getTableColumns(restaurants);
export { publicRestaurant };

export class CommerceError extends Error {
  constructor(public code: string, public details?: unknown) {
    super(code);
  }
}

export async function getProfile(db: Database, userId: string, lock = false) {
  const query = db.select(profileColumns).from(users).where(eq(users.id, userId));
  const [user] = await (lock ? query.for("update") : query);
  if (!user) throw new CommerceError("UNAUTHORIZED");
  return user;
}

export const amount = z.number().int().min(0).max(2147483647);
export const spice = z.number().int().min(0).max(5);
export const constraints = z.object({
  diet: z.enum(diet.enumValues).optional(),
  exclude_allergens: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  max_total: amount.optional(),
  max_eta: amount.optional(),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
}).strict();
export type Limits = z.infer<typeof constraints>;

const strictness = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

export function tighten(previous: Limits, input: Limits = {}) {
  const result = { ...previous };
  if (input.diet && (!previous.diet || strictness[input.diet] > strictness[previous.diet])) {
    result.diet = input.diet;
  }
  if (input.exclude_allergens) {
    result.exclude_allergens = normalizeAllergens([
      ...(previous.exclude_allergens ?? []), ...input.exclude_allergens,
    ]);
  }
  for (const key of ["max_total", "max_eta", "max_spice"] as const) {
    if (input[key] !== undefined) result[key] = Math.min(previous[key] ?? Infinity, input[key]);
  }
  if (input.min_spice !== undefined) result.min_spice = Math.max(previous.min_spice ?? 0, input.min_spice);
  if ((result.min_spice ?? 0) > (result.max_spice ?? 5)) throw new CommerceError("INCOMPATIBLE_SPICE");
  return constraints.parse(result);
}

export function dietaryProfile(user: Profile, limits: Limits) {
  const merged = tighten({ diet: user.diet }, limits);
  return { diet: merged.diet ?? user.diet, allergens: [...user.allergens, ...(limits.exclude_allergens ?? [])] };
}

export function priceSummary(subtotal: number) {
  const delivery_fee = subtotal > 0 && subtotal < 500 ? 40 : 0;
  return { subtotal, delivery_fee, total: subtotal + delivery_fee };
}

export function limitViolation(limits: Limits, total: number, eta: number, level: number) {
  if (total > (limits.max_total ?? Infinity)) return "BUDGET_EXCEEDED";
  if (eta > (limits.max_eta ?? Infinity)) return "ETA_EXCEEDED";
  if (level < (limits.min_spice ?? 0) || level > (limits.max_spice ?? 5)) return "SPICE_VIOLATION";
}
