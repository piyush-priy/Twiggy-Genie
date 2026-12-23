import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { cartItems, carts, dishes, orderPreviews, restaurants } from "../db/schema.js";
import { checkDish } from "./guardrails.js";
import { estimateEta } from "./eta.js";
import {
  amount, CommerceError, constraints, type Database, dietaryProfile, getProfile,
  limitViolation, priceSummary, publicRestaurant, spice, tighten,
} from "./commerce.js";

const dishId = z.string().regex(/^D\d{4}$/);
const extraLine = z.object({ dish_id: dishId, quantity: amount.min(1) }).strict();
export const cartInput = z.object({
  dish_id: dishId,
  quantity: amount,
  approved_max_spice: spice.optional(),
  paired_item: extraLine.optional(),
  additional_items: z.array(extraLine).min(1).max(11).optional(),
  replace_cart: z.boolean().optional(),
  swap_out_dish_id: dishId.optional(),
  constraints: constraints.optional(),
  expected_cart_version: amount.optional(),
  expected_restaurant_id: z.string().regex(/^R\d{3}$/).optional(),
}).strict();

export async function lockCart(tx: Database, userId: string) {
  // The user row serializes first-cart creation, profile edits and checkout.
  const user = await getProfile(tx, userId, true);
  await tx.insert(carts).values({ user_id: userId }).onConflictDoNothing();
  const [cart] = await tx.select().from(carts).where(eq(carts.user_id, userId)).for("update");
  if (!cart) throw new CommerceError("CART_NOT_FOUND");
  const lines = await tx.select().from(cartItems).where(eq(cartItems.cart_id, cart.id)).for("update");
  return {
    user, cart, limits: constraints.parse(cart.constraints),
    quantities: new Map(lines.map(line => [line.dish_id, line.quantity])),
  };
}
type State = Awaited<ReturnType<typeof lockCart>>;

export async function summarize(tx: Database, state: State, validate: boolean) {
  const { user, cart, limits, quantities } = state;
  const rows = quantities.size ? await tx.select().from(dishes)
    .where(inArray(dishes.id, [...quantities.keys()])).orderBy(dishes.id).for("share") : [];
  if (rows.length !== quantities.size) throw new CommerceError("DISH_NOT_FOUND");
  const restaurantId = rows[0]?.restaurant_id;
  if (rows.some(d => d.restaurant_id !== restaurantId)) throw new CommerceError("DIFFERENT_RESTAURANT_IN_CART");
  const [restaurant] = restaurantId ? await tx.select(publicRestaurant).from(restaurants)
    .where(eq(restaurants.id, restaurantId)).for("share") : [];
  if (restaurantId && !restaurant) throw new CommerceError("RESTAURANT_NOT_FOUND");
  const items = rows.map(dish => {
    const quantity = quantities.get(dish.id)!;
    return { dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: dish.price * quantity };
  });
  const prices = priceSummary(items.reduce((sum, line) => sum + line.line_total, 0));
  if (prices.total > 2147483647) throw new CommerceError("TOTAL_OUT_OF_RANGE");
  const eta_minutes = restaurant ? estimateEta(restaurant, user, rows) : null;
  if (validate && restaurant && eta_minutes !== null) {
    if (restaurant.city !== user.city) throw new CommerceError("CITY_MISMATCH");
    const profile = dietaryProfile(user, limits);
    for (const dish of rows) {
      const failure = checkDish(profile, dish, restaurant);
      if (failure) throw new CommerceError(failure.code, failure);
      const violation = limitViolation(limits, prices.total, eta_minutes, dish.spice_level);
      if (violation) throw new CommerceError(violation);
    }
  }
  return {
    restaurant: restaurant ?? null, items, item_count: items.reduce((sum, line) => sum + line.quantity, 0),
    ...prices, eta_minutes, exceeds_budget: prices.total > user.budget,
    constraints: limits, cart_version: cart.version,
  };
}

export async function invalidatePreviews(tx: Database, userId: string) {
  await tx.update(orderPreviews).set({ invalidated_at: new Date() })
    .where(and(eq(orderPreviews.user_id, userId), isNull(orderPreviews.used_at), isNull(orderPreviews.invalidated_at)));
}

export async function saveCart(tx: Database, state: State, restaurantId: string | null) {
  const { cart, quantities, limits } = state;
  await tx.delete(cartItems).where(eq(cartItems.cart_id, cart.id));
  if (quantities.size) {
    await tx.insert(cartItems).values([...quantities].map(([dish_id, quantity]) => ({
      cart_id: cart.id, dish_id, quantity,
    })));
  }
  cart.version++;
  await tx.update(carts).set({
    restaurant_id: restaurantId, constraints: quantities.size ? limits : {},
    version: cart.version, updated_at: new Date(),
  }).where(eq(carts.id, cart.id));
  await invalidatePreviews(tx, cart.user_id);
}

export function viewCart(db: Database, userId: string) {
  return db.transaction(async tx => summarize(tx, await lockCart(tx, userId), false));
}

export async function addToCart(db: Database, userId: string, input: z.infer<typeof cartInput>) {
  const edit = cartInput.parse(input);
  const extras = edit.additional_items ?? (edit.paired_item ? [edit.paired_item] : []);
  if (edit.approved_max_spice !== undefined && (!edit.quantity || extras.length || edit.swap_out_dish_id ||
    edit.replace_cart || edit.expected_cart_version === undefined || !edit.expected_restaurant_id)) {
    throw new CommerceError("INVALID_EDIT");
  }
  if (extras.length && (!edit.quantity || edit.swap_out_dish_id || edit.replace_cart ||
    (edit.additional_items && edit.paired_item) ||
    new Set([edit.dish_id, ...extras.map(line => line.dish_id)]).size !== extras.length + 1)) {
    throw new CommerceError("INVALID_EDIT");
  }
  return db.transaction(async tx => {
    const state = await lockCart(tx, userId);
    const { cart, quantities } = state;
    if (edit.expected_cart_version !== undefined && edit.expected_cart_version !== cart.version) {
      throw new CommerceError("CART_CHANGED");
    }
    if (!edit.quantity) {
      if (edit.swap_out_dish_id || edit.replace_cart) throw new CommerceError("INVALID_EDIT");
      if (!quantities.delete(edit.dish_id)) throw new CommerceError("ITEM_NOT_FOUND");
      if (!quantities.size) state.limits = {};
    } else {
      if (edit.swap_out_dish_id && !quantities.delete(edit.swap_out_dish_id)) {
        throw new CommerceError("ITEM_NOT_FOUND");
      }
      const [target] = await tx.select({ restaurant_id: dishes.restaurant_id, city: restaurants.city, spice: dishes.spice_level })
        .from(dishes).innerJoin(restaurants, eq(restaurants.id, dishes.restaurant_id))
        .where(eq(dishes.id, edit.dish_id)).for("share");
      if (!target) throw new CommerceError("DISH_NOT_FOUND");
      if (edit.expected_restaurant_id && edit.expected_restaurant_id !== target.restaurant_id) {
        throw new CommerceError("RESTAURANT_MISMATCH");
      }
      // Check the destination before offering to replace an otherwise valid cart.
      if (target.city !== state.user.city) throw new CommerceError("CITY_MISMATCH");
      if (cart.restaurant_id && cart.restaurant_id !== target.restaurant_id) {
        if (!edit.replace_cart) throw new CommerceError("DIFFERENT_RESTAURANT_IN_CART");
        quantities.clear();
      }
      if (edit.approved_max_spice !== undefined) {
        // Only this cart's upper spice bound can change. Recheck every other constraint below.
        if (cart.restaurant_id !== target.restaurant_id || state.limits.max_spice === undefined ||
          target.spice <= state.limits.max_spice || target.spice !== edit.approved_max_spice ||
          quantities.has(edit.dish_id)) throw new CommerceError("INVALID_EDIT");
        state.limits.max_spice = target.spice;
      }
      state.limits = tighten(state.limits, edit.constraints);
      quantities.set(edit.dish_id, edit.quantity);
      // Validate the entire meal before saving any lines or invalidating a preview.
      for (const line of extras) quantities.set(line.dish_id, line.quantity);
    }
    const summary = await summarize(tx, state, edit.quantity > 0);
    await saveCart(tx, state, summary.restaurant?.id ?? null);
    return { ...summary, cart_version: cart.version };
  });
}
