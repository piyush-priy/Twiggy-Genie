import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { orders, restaurants } from "../db/schema.js";
import { CommerceError, type Database } from "./commerce.js";

export const trackingInput = z.object({ order_id: z.string().min(1).max(128) }).strict();
export const cancellationInput = trackingInput.extend({ reason: z.string().max(500).optional() });

const stages = [
  [0, "PLACED"], [15, "ACCEPTED"], [45, "PREPARING"],
  [90, "OUT_FOR_DELIVERY"], [150, "DELIVERED"],
] as const;

export function timelineFor(placed: Date, cancelled: Date | null, now: Date) {
  const elapsed = Math.max(0, (cancelled ?? now).getTime() - placed.getTime());
  const events: { status: typeof orders.$inferSelect["status"]; timestamp: string }[] = [];
  for (const [seconds, status] of stages) {
    if (seconds * 1000 > elapsed) break;
    events.push({ status, timestamp: new Date(placed.getTime() + seconds * 1000).toISOString() });
  }
  if (cancelled) events.push({ status: "CANCELLED", timestamp: cancelled.toISOString() });
  return events;
}

async function currentOrder(tx: Database, userId: string, orderId: string) {
  const owned = and(eq(orders.user_id, userId), eq(orders.id, orderId));
  const [order] = await tx.select().from(orders).where(owned).for("update");
  if (!order) throw new CommerceError("ORDER_NOT_FOUND");
  const [clock] = await tx.select({ now: sql<Date>`clock_timestamp()`.mapWith(orders.placed_at) }).from(orders).where(owned);
  const now = clock!.now;
  const timeline = timelineFor(order.placed_at, order.cancelled_at, now);
  const status = timeline.at(-1)!.status;
  return { order, owned, now, timeline, status };
}

export async function trackOrder(db: Database, userId: string, input: z.infer<typeof trackingInput>) {
  const { order_id } = trackingInput.parse(input);
  return db.transaction(async tx => {
    const { order, owned, now, timeline, status } = await currentOrder(tx, userId, order_id);
    if (order.status !== status) await tx.update(orders).set({ status, updated_at: now }).where(owned);
    const [place] = await tx.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, order.restaurant_id));
    return { order_id, restaurant_name: place!.name, status, timeline,
      eta_minutes: order.eta_minutes, placed_at: order.placed_at.toISOString() };
  });
}

export async function cancelOrder(db: Database, userId: string, input: z.infer<typeof cancellationInput>) {
  const { order_id } = cancellationInput.parse(input);
  return db.transaction(async tx => {
    const { order, owned, now, status } = await currentOrder(tx, userId, order_id);
    if (status !== "PLACED" && status !== "ACCEPTED") throw new CommerceError("ORDER_NOT_CANCELLABLE");
    await tx.update(orders).set({ status: "CANCELLED", cancelled_at: now, updated_at: now }).where(owned);
    return { order_id, status: "CANCELLED" as const, refunded_amount: order.total };
  });
}
