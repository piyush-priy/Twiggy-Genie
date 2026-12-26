import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { orders } from "../src/db/schema.js";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

it.skipIf(!process.env.DATABASE_URL)("serves the eight MCP tools over authenticated Streamable HTTP", async () => {
  const pg = postgres(process.env.DATABASE_URL!, { max: 1, connect_timeout: 5 });
  const rollback = new Error("Discard simulated orders");
  try {
    await drizzle(pg).transaction(async tx => {
      const server = createApp(tx, true).listen(0, "127.0.0.1");
      const clients: Client[] = [];
      await once(server, "listening");
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing port");
        const base = "http://127.0.0.1:" + address.port;
        const url = new URL("/mcp", base);
        async function connect(path = "/eval/token") {
          const response = await fetch(base + "/api"+path, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["tree nuts"], budget: 500 }),
          });
          expect(response.status).toBe(201);
          const { token } = await response.json();
          const headers = { Authorization: "Bearer " + token };
          const client = new Client({ name: "twiggy-test", version: "1.0.0" });
          clients.push(client);
          await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
          async function call(name: string, args: Record<string, unknown> = {}, error?: string) {
            const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
            const first = result.content[0];
            if (first?.type !== "text") throw new Error("Missing text result");
            if (error) {
              expect(result.isError).toBe(true);
              expect(first.text).toContain(error);
              return {};
            }
            expect(result.isError, first.text).toBeFalsy();
            expect(result.structuredContent).toEqual(JSON.parse(first.text));
            return result.structuredContent!;
          }
          return { client, headers, call };
        }

        for (const method of ["GET", "POST", "DELETE"]) {
          expect((await fetch(url, { method })).status).toBe(401);
        }
        const a = await connect();
        const b = await connect();
        const guest = await connect("/auth/guest");
        await guest.call("add_to_cart", { dish_id:"D0001",quantity:1 });
        await guest.call("preview_order", {}, "SIGN_IN_REQUIRED");
        await guest.call("place_order", {confirmation_id:"stale-preview"}, "SIGN_IN_REQUIRED");
        expect((await fetch(url, { method: "POST", headers: { ...a.headers, Origin: "https://foreign.invalid" } })).status).toBe(403);
        const { tools } = await a.client.listTools();
        expect(tools.map(t => t.name).sort()).toEqual([
          "add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order",
          "search_restaurants", "track_order", "view_cart",
        ]);
        for (const tool of tools) {
          expect(tool.inputSchema.type).toBe("object");
          expect(tool.outputSchema?.type).toBe("object");
        }
        expect((await fetch(base + "/ready")).status).toBe(200);
        const profile = async () => (await fetch(base + "/api/me", { headers: a.headers })).json();
        const before = await profile();
        for (const restaurant_id of ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]) {
          const result = await a.call("get_menu", { restaurant_id });
          const place = result.restaurant as { city: string; name: string };
          expect(place).toMatchObject({ id: restaurant_id, is_open: true });
          const search = await a.call("search_restaurants", { city: place.city, query: place.name });
          expect(search.restaurants).toMatchObject([{ id: restaurant_id, is_open: true }]);
          expect(JSON.stringify([result, search])).not.toContain("description");
        }
        expect(await profile()).toEqual(before);
        expect((await a.call("view_cart")).item_count).toBe(0);
        expect(await (await fetch(base + "/api/orders", { headers: a.headers })).json()).toEqual({orders:[]});
        const menu = await a.call("get_menu", { restaurant_id: "R001" });
        expect(menu.dishes).toContainEqual(expect.objectContaining({ id: "D0001" }));
        await a.call("view_cart", { user_id: "foreign" }, "user_id");
        await a.call("place_order", {}, "confirmation_id");
        await a.call("add_to_cart", { dish_id: "D0002", quantity: 1 }, "DIET_VIOLATION");
        await a.call("add_to_cart", { dish_id: "D0003", quantity: 1 }, "ALLERGEN_VIOLATION");
        await a.call("add_to_cart", { dish_id: "D0301", quantity: 1 }, "RESTAURANT_CLOSED");
        const dosa = { dish_id: "D0001", quantity: 1 };
        await a.call("add_to_cart", { ...dosa, constraints: { max_total: 382 } }, "BUDGET_EXCEEDED");
        await a.call("add_to_cart", dosa);
        expect((await b.call("view_cart")).item_count).toBe(0);
        const stale = await a.call("preview_order");
        await a.call("add_to_cart", { ...dosa, quantity: 2 });
        await a.call("place_order", { confirmation_id: stale.confirmation_id }, "PREVIEW_STALE");
        await a.call("add_to_cart", dosa);
        const { confirmation_id } = await a.call("preview_order");
        await b.call("place_order", { confirmation_id }, "INVALID_CONFIRMATION_ID");
        const { order_id } = await a.call("place_order", { confirmation_id });
        await a.call("place_order", { confirmation_id }, "CONFIRMATION_ALREADY_USED");
        await b.call("track_order", { order_id }, "ORDER_NOT_FOUND");
        await b.call("cancel_order", { order_id }, "ORDER_NOT_FOUND");
        await a.call("cancel_order", { order_id });
        expect((await a.call("track_order", { order_id })).status).toBe("CANCELLED");
        await a.call("add_to_cart", { ...dosa, quantity: 6 });
        const preview = await a.call("preview_order");
        const approval = { confirmation_id: preview.confirmation_id, confirm_high_value: true };
        await a.call("place_order", approval, "BUDGET_OVERRIDE_REQUIRED");
        const approved = { ...approval, confirm_budget_override: true };
        const challenge = await a.call("place_order", approved);
        expect(challenge.status).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
        const second = await a.call("place_order", { ...approved, challenge_id: challenge.challenge_id });
        await tx.update(orders).set({ placed_at: new Date(Date.now() - 151000) })
          .where(eq(orders.id, String(second.order_id)));
        expect((await a.call("track_order", { order_id: second.order_id })).status).toBe("DELIVERED");
        const history = async (headers: typeof a.headers) => {
          const response = await fetch(base + "/api/orders", {headers});
          expect(response.status).toBe(200);
          return (await response.json()).orders;
        };
        expect(await history(b.headers)).toEqual([]);
        const invoices = await history(a.headers);
        expect(invoices).toHaveLength(2);
        expect(invoices.find((o: {order_id:string})=>o.order_id===order_id)).toMatchObject({
          status:"CANCELLED", subtotal:343, delivery_fee:40, total:383,
          items:[{dish_id:"D0001",name:"Mysore Masala Dosa",quantity:1,unit_price:343,line_total:343}],
        });
        expect(invoices.find((o: {order_id:string})=>o.order_id===second.order_id)).toMatchObject({
          status:"DELIVERED", delivery_fee:0, total:2058, items:[{quantity:6,line_total:2058}],
        });
        await fetch(base + "/api/auth/logout", { method: "POST", headers: a.headers });
        expect((await fetch(url, { method: "POST", headers: a.headers })).status).toBe(401);
      } finally {
        await Promise.allSettled(clients.map(client => client.close()));
        server.close();
      }
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    await pg.end();
  }
}, 30000);
