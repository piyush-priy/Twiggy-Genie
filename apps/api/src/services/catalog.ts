import { z } from "zod";
import { eq } from "drizzle-orm";
import { restaurants, dishes, city, vegType } from "../db/schema.js";
import { checkAllergens, checkDiet } from "./guardrails.js";
import { travelMinutes } from "./eta.js";
import {
  amount, CommerceError, constraints, type Database, dietaryProfile, getProfile,
  limitViolation, priceSummary, publicRestaurant, spice,
} from "./commerce.js";

const filters = constraints.extend({ max_price: amount.optional() });
export const searchInput = filters.extend({
  city: z.enum(city.enumValues).optional(),
  cuisine: z.string().trim().max(100).optional(),
  query: z.string().trim().max(200).optional(),
  veg_type: z.enum(vegType.enumValues).optional(),
  jain_friendly: z.boolean().optional(),
  price_band: z.number().int().min(1).max(4).optional(),
  min_rating: z.number().min(0).max(5).optional(),
  spice_level: spice.optional(),
  open_only: z.boolean().optional(),
  limit: z.number().int().min(1).max(25).optional(),
});
export const menuInput = filters.extend({
  restaurant_id: z.string().regex(/^R\d{3}$/),
  safe_only: z.boolean().optional(),
});

function annotate(dish: typeof dishes.$inferSelect, travel: number,
  profile: ReturnType<typeof dietaryProfile>, filter: z.infer<typeof filters>) {
  const eta_minutes = travel + dish.prep_minutes;
  if (dish.price > (filter.max_price ?? Infinity) ||
    limitViolation(filter, priceSummary(dish.price).total, eta_minutes, dish.spice_level)) return null;
  const safety_warnings: string[] = [];
  if (!checkDiet(profile.diet, dish)) safety_warnings.push("DIET_VIOLATION");
  const allergy = checkAllergens(profile.allergens, dish.allergens);
  if (allergy) safety_warnings.push(allergy.code);
  const { restaurant_id, ...item } = dish;
  return { ...item, eta_minutes, safety_warnings, is_safe_for_user: !safety_warnings.length };
}

export async function searchRestaurants(db: Database, userId: string, input: z.infer<typeof searchInput> = {}) {
  const filter = searchInput.parse(input);
  const user = await getProfile(db, userId);
  const profile = dietaryProfile(user, filter);
  const query = filter.query?.toLowerCase() ?? "";
  const rows = await db.select({ restaurant: publicRestaurant, dish: dishes })
    .from(restaurants).innerJoin(dishes, eq(dishes.restaurant_id, restaurants.id))
    .where(eq(restaurants.city, filter.city ?? user.city));
  type Match = typeof rows[number]["restaurant"] & { estimated_eta_minutes: number; matching_dishes_count: number };
  const matches = new Map<string, Match>();
  for (const { restaurant, dish } of rows) {
    if ((filter.open_only !== false && !restaurant.is_open)
      || restaurant.rating < (filter.min_rating ?? 0)
      || !restaurant.cuisine.toLowerCase().includes(filter.cuisine?.toLowerCase() ?? "")
      || (filter.price_band && restaurant.price_band !== filter.price_band)
      || (filter.veg_type && dish.veg_type !== filter.veg_type)
      || (filter.jain_friendly !== undefined && dish.jain_friendly !== filter.jain_friendly)
      || (filter.spice_level !== undefined && dish.spice_level !== filter.spice_level)
      || ![restaurant.name, restaurant.cuisine, dish.name].some(value => value.toLowerCase().includes(query))) continue;
    const item = annotate(dish, travelMinutes(restaurant, user), profile, filter);
    if (!item?.is_safe_for_user) continue;
    const match = matches.get(restaurant.id) ?? {
      ...restaurant, estimated_eta_minutes: item.eta_minutes, matching_dishes_count: 0,
    };
    match.matching_dishes_count++;
    match.estimated_eta_minutes = Math.min(match.estimated_eta_minutes, item.eta_minutes);
    matches.set(restaurant.id, match);
  }
  return { restaurants: [...matches.values()].sort((a, b) =>
    a.estimated_eta_minutes - b.estimated_eta_minutes || a.id.localeCompare(b.id)).slice(0, filter.limit ?? 10) };
}

export async function getMenu(db: Database, userId: string, input: z.infer<typeof menuInput>) {
  const filter = menuInput.parse(input);
  const user = await getProfile(db, userId);
  const profile = dietaryProfile(user, filter);
  const [restaurant] = await db.select(publicRestaurant).from(restaurants)
    .where(eq(restaurants.id, filter.restaurant_id));
  if (!restaurant) throw new CommerceError("RESTAURANT_NOT_FOUND");
  const travel_minutes = travelMinutes(restaurant, user);
  const rows = await db.select().from(dishes).where(eq(dishes.restaurant_id, restaurant.id)).orderBy(dishes.id);
  const menu = rows.map(d => annotate(d, travel_minutes, profile, filter))
    .filter(item => item !== null && (filter.safe_only === false || item.is_safe_for_user));
  return { restaurant: { ...restaurant, travel_minutes }, dishes: menu };
}
