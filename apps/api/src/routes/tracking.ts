import { Router } from "express";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { sessions } from "../db/schema.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { CommerceError, type Database } from "../services/commerce.js";
import { trackOrder } from "../services/simulator.js";

export function trackingRoutes(db: Database) {
  const router = Router();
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
