import { randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { orderItems, orderPreviews, orders } from "../db/schema.js";
import { tokenHash } from "./auth.js";
import { invalidatePreviews, lockCart, saveCart, summarize } from "./cart.js";
import { CommerceError, constraints, type Database, tighten } from "./commerce.js";

export const previewInput = z.object({ constraints: constraints.optional() }).strict();
export const placementInput = z.object({
  confirmation_id: z.string().min(1).max(128),
  confirm_budget_override: z.boolean().optional(),
  confirm_high_value: z.boolean().optional(),
  challenge_id: z.string().min(1).max(128).optional(),
}).strict();

function snapshot(state: Awaited<ReturnType<typeof lockCart>>, summary: Awaited<ReturnType<typeof summarize>>) {
  const { user, cart } = state;
  if (!summary.restaurant || summary.eta_minutes === null) throw new CommerceError("EMPTY_CART");
  return {
    user_id: user.id, restaurant_id: summary.restaurant.id, city: user.city,
    address: user.address, lat: user.lat, lng: user.lng,
    subtotal: summary.subtotal, delivery_fee: summary.delivery_fee, total: summary.total,
    eta_minutes: summary.eta_minutes, cart_id: cart.id, cart_version: cart.version,
    profile_version: user.profile_version, items_snapshot: summary.items,
    constraints: state.limits, requires_high_value_confirm: summary.total > 2000,
  };
}

export async function previewOrder(db: Database, userId: string, input: z.infer<typeof previewInput> = {}) {
  const request = previewInput.parse(input);
  return db.transaction(async tx => {
    const state = await lockCart(tx, userId);
    state.limits = tighten(state.limits, request.constraints);
    const summary = await summarize(tx, state, true);
    if (!summary.restaurant) throw new CommerceError("EMPTY_CART");
    if (!isDeepStrictEqual(state.limits, state.cart.constraints)) {
      await saveCart(tx, state, summary.restaurant.id);
    } else {
      await invalidatePreviews(tx, userId);
    }
    const data = snapshot(state, summary);
    const confirmation_id = "conf_" + randomBytes(32).toString("hex");
    const [preview] = await tx.insert(orderPreviews).values({
      ...data, confirmation_id, expires_at: sql`clock_timestamp() + interval '10 minutes'`,
    }).returning({ expires: orderPreviews.expires_at });
    return {
      ...summary, cart_version: data.cart_version, confirmation_id, delivery_address: data.address,
      expires_at: preview!.expires.toISOString(), requires_high_value_confirm: data.requires_high_value_confirm,
    };
  });
}

export async function placeOrder(db: Database, userId: string, input: z.infer<typeof placementInput>) {
  const request = placementInput.parse(input);
  return db.transaction(async tx => {
    const state = await lockCart(tx, userId);
    const owned = and(eq(orderPreviews.user_id, userId), eq(orderPreviews.confirmation_id, request.confirmation_id));
    const [preview] = await tx.select().from(orderPreviews).where(owned).for("update");
    if (!preview) throw new CommerceError("INVALID_CONFIRMATION_ID");
    if (preview.used_at) throw new CommerceError("CONFIRMATION_ALREADY_USED");
    if (preview.invalidated_at) throw new CommerceError("PREVIEW_STALE");
    if (preview.expires_at.getTime() <= Date.now()) throw new CommerceError("CONFIRMATION_EXPIRED");

    const summary = await summarize(tx, state, true);
    const data = snapshot(state, summary);
    for (const key of Object.keys(data) as (keyof typeof data)[]) {
      if (!isDeepStrictEqual(data[key], preview[key])) throw new CommerceError("PREVIEW_STALE");
    }
    if (summary.exceeds_budget && !request.confirm_budget_override) {
      throw new CommerceError("BUDGET_OVERRIDE_REQUIRED");
    }

    const valid = and(owned, isNull(orderPreviews.used_at), isNull(orderPreviews.invalidated_at),
      gt(orderPreviews.expires_at, sql`clock_timestamp()`));
    if (data.requires_high_value_confirm) {
      if (!preview.challenge_hash) {
        const challenge_id = randomBytes(32).toString("hex");
        const [issued] = await tx.update(orderPreviews).set({
          challenge_hash: tokenHash(challenge_id), challenge_issued_at: sql`clock_timestamp()`,
        }).where(valid).returning({ id: orderPreviews.confirmation_id });
        if (!issued) throw new CommerceError("CONFIRMATION_EXPIRED");
        return {
          status: "HIGH_VALUE_CONFIRMATION_REQUIRED" as const, challenge_id,
          confirmation_id: issued.id, total: data.total, expires_at: preview.expires_at.toISOString(),
        };
      }
      if (!request.confirm_high_value || !request.challenge_id || tokenHash(request.challenge_id) !== preview.challenge_hash) {
        throw new CommerceError("INVALID_HIGH_VALUE_CHALLENGE");
      }
    }

    const [used] = await tx.update(orderPreviews).set({ used_at: sql`clock_timestamp()`, challenge_hash: null })
      .where(valid).returning({ id: orderPreviews.confirmation_id });
    if (!used) throw new CommerceError("CONFIRMATION_EXPIRED");
    const order_id = "ORD-" + randomUUID();
    const [order] = await tx.insert(orders).values({
      id: order_id, confirmation_id: used.id, user_id: userId, restaurant_id: data.restaurant_id,
      address: data.address, city: data.city, lat: data.lat, lng: data.lng,
      subtotal: data.subtotal, delivery_fee: data.delivery_fee, total: data.total,
      eta_minutes: data.eta_minutes, placed_at: sql`clock_timestamp()`,
    }).returning();
    await tx.insert(orderItems).values(summary.items.map(item => ({
      order_id, dish_id: item.dish_id, dish_name: item.name, unit_price: item.unit_price, quantity: item.quantity,
    })));
    state.quantities.clear();
    await saveCart(tx, state, null);
    return { status: "PLACED" as const, order_id, total: data.total,
      eta_minutes: data.eta_minutes, placed_at: order!.placed_at.toISOString() };
  });
}
