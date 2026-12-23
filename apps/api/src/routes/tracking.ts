import { Router } from "express";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { orderItems, orders, restaurants, sessions } from "../db/schema.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { CommerceError, type Database } from "../services/commerce.js";
import { timelineFor, trackOrder } from "../services/simulator.js";

export function trackingRoutes(db: Database) {
  const router = Router();
  router.get("/", requireAuth(db), async (req, res) => {
    // Only the authenticated owner's rows. Use the original order lines, never today's menu prices.
    const rows = await db.select({
      order_id: orders.id, restaurant_name: restaurants.name, placed_at: orders.placed_at,
      cancelled: orders.cancelled_at, delivery_address: orders.address, city: orders.city,
      subtotal: orders.subtotal, delivery_fee: orders.delivery_fee, total: orders.total,
      item: { dish_id: orderItems.dish_id, name: orderItems.dish_name,
        unit_price: orderItems.unit_price, quantity: orderItems.quantity },
      now: sql<Date>`statement_timestamp()`.mapWith(orders.placed_at),
    }).from(orders).innerJoin(orderItems, eq(orderItems.order_id, orders.id))
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurant_id))
      .where(eq(orders.user_id, req.user!.id))
      .orderBy(desc(orders.placed_at), orders.id, orderItems.dish_id);
    type Row = typeof rows[number];
    type Invoice = Omit<Row, "item" | "cancelled" | "now"> & {
      status: string; items: (Row["item"] & { line_total: number })[];
    };
    const history = new Map<string, Invoice>();
    for (const { item, cancelled, now, ...order } of rows) {
      const invoice: Invoice = history.get(order.order_id) ?? {
        ...order, status: timelineFor(order.placed_at, cancelled, now).at(-1)!.status, items: [],
      };
      invoice.items.push({ ...item, line_total: item.unit_price * item.quantity });
      history.set(order.order_id, invoice);
    }
    res.set("Cache-Control", "private, no-store").json({ orders: [...history.values()] });
  });
  router.get("/:orderId/stream", requireAuth(db), async (req, res) => {
    const userId = req.user!.id;
    const order_id = req.params.orderId;
    if (typeof order_id !== "string" || order_id.length > 128) {
      res.status(404).json({ error: "ORDER_NOT_FOUND" });
      return;
    }
    const read = () => trackOrder(db, userId, { order_id });
    let initial;
    try {
      initial = await read();
    } catch (error) {
      if (!(error instanceof CommerceError)) throw error;
      res.status(404).json({ error: error.code });
      return;
    }
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-store",
      "X-Accel-Buffering": "no",
    });
    let timer: NodeJS.Timeout;
    let previous = "";
    let lastSent = 0;
    res.on("close", () => clearTimeout(timer));

    function publish(update: Awaited<ReturnType<typeof read>>) {
      if (res.destroyed) return;
      if (previous !== update.status) {
        res.write(`event: order\ndata: ${JSON.stringify(update)}\n\n`);
        previous = update.status;
        lastSent = Date.now();
      } else if (Date.now() - lastSent >= 15000) {
        res.write(": keepalive\n\n");
        lastSent = Date.now();
      }
      if (update.status === "CANCELLED" || update.status === "DELIVERED") {
        res.end();
        return;
      }
      timer = setTimeout(poll, 1000);
    }

    async function poll() {
      try {
        const [session] = await db.select({ id: sessions.id }).from(sessions).where(and(
          eq(sessions.id, req.sessionId!), eq(sessions.user_id, userId),
          isNull(sessions.revoked_at), gt(sessions.expires_at, sql`now()`)));
        if (!session) {
          res.end();
          return;
        }
        publish(await read());
      } catch {
        res.end();
      }
    }
    publish(initial);
  });
  return router;
}
