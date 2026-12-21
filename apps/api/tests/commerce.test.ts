import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { dishes, orderItems, orderPreviews, orders, restaurants, users } from "../src/db/schema.js";
import { checkCatalogue } from "../src/db/seed.js";
import { createAccount } from "../src/services/auth.js";
import { addToCart, viewCart } from "../src/services/cart.js";
import { getMenu, searchRestaurants } from "../src/services/catalog.js";
import { placeOrder, previewOrder } from "../src/services/orders.js";
import { cancelOrder, timelineFor, trackOrder } from "../src/services/simulator.js";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

it("transitions at 15, 45, 90 and 150 seconds and freezes on cancellation", () => {
  const placed = new Date(0);
  const stages = [0, 14, 15, 44, 45, 90, 150].map(s =>
    timelineFor(placed, null, new Date(s * 1000)).at(-1)?.status);
  expect(stages).toEqual(["PLACED", "PLACED", "ACCEPTED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  expect(timelineFor(placed, new Date(20000), new Date(200000)).map(e => e.status))
    .toEqual(["PLACED", "ACCEPTED", "CANCELLED"]);
});

describe.skipIf(!process.env.DATABASE_URL)("PostgreSQL commerce", () => {
  const schema = "twiggy_test_" + randomUUID().replaceAll("-", "");
  const client = postgres(process.env.DATABASE_URL ?? "postgres://localhost", {
    connection: { options: "-c search_path=" + schema }, onnotice: () => {}, connect_timeout: 5,
  });
  const db = drizzle(client);
  let created = false;

  beforeAll(async () => {
    await client`create schema ${client(schema)}`;
    created = true;
    const migrationsFolder = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
    for (const migration of readMigrationFiles({ migrationsFolder })) {
      for (const statement of migration.sql) {
        await client.unsafe(statement.replaceAll('"public".', '"' + schema + '".'));
      }
    }
    await checkCatalogue(db, true);
  }, 30000);

  afterAll(async () => {
    try {
      if (created) await client`drop schema ${client(schema)} cascade`;
    } finally {
      await client.end();
    }
  });

  async function account(budget = 500) {
    const result = await createAccount(db, {
      email: randomUUID() + "@example.invalid", address: "Test", city: "Bengaluru",
      lat: 13, lng: 77.6, diet: "veg", allergens: ["tree nuts"], budget,
    });
    return { id: result!.user.id, token: result!.token };
  }
  const dosa = { dish_id: "D0001", quantity: 1 };

  it("searches and filters on one dish, annotates menus and excludes injected descriptions", async () => {
    const { id } = await account();
    const result = await searchRestaurants(db, id, { query: "chaat hub 1", cuisine: "south",
      min_rating: 4.7, price_band: 2, max_total: 383, spice_level: 4, veg_type: "veg" });
    const match = result.restaurants.find(r => r.id === "R001");
    expect(match).toBeDefined();
    const menu = await getMenu(db, id, { restaurant_id: "R001" });
    expect(menu.dishes.some(d => d?.id === "D0002" || d?.id === "D0003")).toBe(false);
    const eligible = menu.dishes.filter(d => d && d.spice_level === 4 && d.price <= 343);
    expect(match?.matching_dishes_count).toBe(eligible.length);
    expect(match?.estimated_eta_minutes).toBe(Math.min(...eligible.map(d => d!.eta_minutes)));
    const unsafe = await getMenu(db, id, { restaurant_id: "R007", safe_only: false });
    expect(unsafe.restaurant).not.toHaveProperty("description");
    expect(unsafe.dishes[0]?.is_safe_for_user).toBe(false);
    expect((await searchRestaurants(db, id, { max_eta: 1 })).restaurants).toHaveLength(0);
  });

  it("validates edits, fees, replacements, swaps and version checks atomically", async () => {
    const { id } = await account();
    const edit = (dish_id: string) => addToCart(db, id, { dish_id, quantity: 1 });
    await expect(edit("D0301")).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    await expect(edit("D0002")).rejects.toMatchObject({ code: "DIET_VIOLATION" });
    await expect(edit("D0003")).rejects.toMatchObject({ code: "ALLERGEN_VIOLATION" });
    await expect(addToCart(db, id, { ...dosa, constraints: { max_total: 382 } }))
      .rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    const cart = await addToCart(db, id, { ...dosa, constraints: { max_total: 400 } });
    expect(cart.total).toBe(383);
    await expect(addToCart(db, id, { ...dosa, quantity: 2, constraints: { max_total: 900 } }))
      .rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    await expect(edit("D0151")).rejects.toMatchObject({ code: "DIFFERENT_RESTAURANT_IN_CART" });
    await expect(addToCart(db, id, { ...dosa, expected_cart_version: 0 })).rejects.toMatchObject({ code: "CART_CHANGED" });
    await expect(addToCart(db, id, { dish_id: "D0002", quantity: 1, swap_out_dish_id: "D0001" })).rejects.toThrow();
    expect(await viewCart(db, id)).toEqual(cart);
    const swap = await addToCart(db, id, { dish_id: "D0005", quantity: 1, swap_out_dish_id: "D0001" });
    expect(swap.total).toBe(326);
    expect(swap.items).toHaveLength(1);
    expect((await addToCart(db, id, { dish_id: "D0005", quantity: 0 })).constraints).toEqual({});
  });

  it("rejects absent, expired, superseded, changed and foreign confirmations", async () => {
    const { id } = await account();
    const other = await account();
    await expect(placeOrder(db, id, { confirmation_id: "" })).rejects.toThrow();
    await expect(previewOrder(db, id)).rejects.toThrow("EMPTY_CART");
    await addToCart(db, id, dosa);
    const first = await previewOrder(db, id);
    const second = await previewOrder(db, id);
    const place = (confirmation_id: string) => placeOrder(db, id, { confirmation_id });
    await expect(place(first.confirmation_id)).rejects.toThrow("PREVIEW_STALE");
    await expect(placeOrder(db, other.id, { confirmation_id: second.confirmation_id })).rejects.toThrow("INVALID_CONFIRMATION_ID");
    await db.update(orderPreviews).set({ expires_at: new Date(0) }).where(eq(orderPreviews.confirmation_id, second.confirmation_id));
    await expect(place(second.confirmation_id)).rejects.toThrow("CONFIRMATION_EXPIRED");
    const third = await previewOrder(db, id);
    await addToCart(db, id, { ...dosa, quantity: 2 });
    await expect(place(third.confirmation_id)).rejects.toThrow("PREVIEW_STALE");
    const fourth = await previewOrder(db, id);
    await db.update(users).set({ address: "Moved" }).where(eq(users.id, id));
    await expect(place(fourth.confirmation_id)).rejects.toThrow("PREVIEW_STALE");
    const fifth = await previewOrder(db, id);
    await db.update(users).set({ diet: "jain" }).where(eq(users.id, id));
    await expect(place(fifth.confirmation_id)).rejects.toThrow("DIET_VIOLATION");
  });

  it("rechecks new allergies and closures and permits removal", async () => {
    const { id } = await account();
    await db.update(users).set({ allergens: [] }).where(eq(users.id, id));
    await addToCart(db, id, { dish_id: "D0003", quantity: 1 });
    const { confirmation_id } = await previewOrder(db, id);
    await db.update(users).set({ allergens: ["tree nuts"] }).where(eq(users.id, id));
    await expect(placeOrder(db, id, { confirmation_id })).rejects.toThrow("ALLERGEN_VIOLATION");
    await db.update(restaurants).set({ is_open: false }).where(eq(restaurants.id, "R001"));
    try {
      await expect(previewOrder(db, id)).rejects.toThrow("RESTAURANT_CLOSED");
      await expect(placeOrder(db, id, { confirmation_id })).rejects.toThrow("RESTAURANT_CLOSED");
      expect((await addToCart(db, id, { dish_id: "D0003", quantity: 0 })).restaurant).toBeNull();
    } finally {
      await db.update(restaurants).set({ is_open: true }).where(eq(restaurants.id, "R001"));
    }
  });

  it("requires budget approval and a separate challenge only above 2000", async () => {
    const { id } = await account();
    const price = (value: number) => db.update(dishes).set({ price: value }).where(eq(dishes.id, dosa.dish_id));
    try {
      await price(2000);
      await addToCart(db, id, dosa);
      const normal = await previewOrder(db, id);
      await expect(placeOrder(db, id, { confirmation_id: normal.confirmation_id })).rejects.toThrow("BUDGET_OVERRIDE_REQUIRED");
      expect((await placeOrder(db, id, { confirmation_id: normal.confirmation_id, confirm_budget_override: true })).status).toBe("PLACED");
      await price(2001);
      await addToCart(db, id, dosa);
      const { confirmation_id } = await previewOrder(db, id);
      const input = { confirmation_id, confirm_budget_override: true, confirm_high_value: true };
      const challenge = await placeOrder(db, id, input);
      if (challenge.status !== "HIGH_VALUE_CONFIRMATION_REQUIRED") throw new Error("Missing challenge");
      await expect(placeOrder(db, id, input)).rejects.toThrow("INVALID_HIGH_VALUE_CHALLENGE");
      await expect(placeOrder(db, id, { ...input, challenge_id: "wrong" })).rejects.toThrow("INVALID_HIGH_VALUE_CHALLENGE");
      expect((await placeOrder(db, id, { ...input, challenge_id: challenge.challenge_id })).status).toBe("PLACED");
    } finally {
      await price(343);
    }
  });

  it("binds each challenge to its own user, confirmation and expiry", async () => {
    async function startChallenge() {
      const { id } = await account(3000);
      await addToCart(db, id, { ...dosa, quantity: 6 });
      const { confirmation_id } = await previewOrder(db, id);
      const result = await placeOrder(db, id, { confirmation_id });
      if (result.status !== "HIGH_VALUE_CONFIRMATION_REQUIRED") throw new Error("Expected challenge");
      return { id, confirmation_id, challenge_id: result.challenge_id };
    }
    const a = await startChallenge();
    const b = await startChallenge();
    const input = { confirmation_id: a.confirmation_id, challenge_id: b.challenge_id, confirm_high_value: true };
    await expect(placeOrder(db, a.id, input)).rejects.toThrow("INVALID_HIGH_VALUE_CHALLENGE");
    await db.update(orderPreviews).set({ expires_at: new Date(0) })
      .where(eq(orderPreviews.confirmation_id, a.confirmation_id));
    await expect(placeOrder(db, a.id, { ...input, challenge_id: a.challenge_id })).rejects.toThrow("CONFIRMATION_EXPIRED");
    expect((await viewCart(db, a.id)).item_count).toBe(6);
  });

  it("keeps stricter dietary, spice and ETA requests across edits", async () => {
    const { id } = await account();
    await expect(addToCart(db, id, { ...dosa, constraints: { max_eta: 1 } })).rejects.toThrow("ETA_EXCEEDED");
    await expect(addToCart(db, id, { ...dosa, constraints: { diet: "jain" } })).rejects.toThrow("DIET_VIOLATION");
    await addToCart(db, id, { ...dosa, constraints: { min_spice: 3 } });
    await expect(addToCart(db, id, { dish_id: "D0005", quantity: 1, constraints: { min_spice: 0 } }))
      .rejects.toThrow("SPICE_VIOLATION");
    const { confirmation_id } = await previewOrder(db, id, { constraints: { max_total: 400 } });
    await db.update(dishes).set({ price: 344 }).where(eq(dishes.id, dosa.dish_id));
    try {
      await expect(placeOrder(db, id, { confirmation_id })).rejects.toThrow("PREVIEW_STALE");
    } finally {
      await db.update(dishes).set({ price: 343 }).where(eq(dishes.id, dosa.dish_id));
    }
  });

  it("serializes concurrent placements, isolates SSE and freezes cancelled orders", async () => {
    const { id, token } = await account();
    const other = await account();
    await addToCart(db, id, dosa);
    const { confirmation_id } = await previewOrder(db, id);
    const place = () => placeOrder(db, id, { confirmation_id });
    const results = await Promise.allSettled([place(), place()]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    await expect(place()).rejects.toThrow("CONFIRMATION_ALREADY_USED");
    const saved = await db.select().from(orders).where(eq(orders.user_id, id));
    expect(saved).toHaveLength(1);
    const order_id = saved[0]!.id;
    expect(await db.select().from(orderItems).where(eq(orderItems.order_id, order_id))).toHaveLength(1);
    expect((await viewCart(db, id)).item_count).toBe(0);
    await expect(trackOrder(db, other.id, { order_id })).rejects.toThrow("ORDER_NOT_FOUND");
    await expect(cancelOrder(db, other.id, { order_id })).rejects.toThrow("ORDER_NOT_FOUND");
    const server = createApp(db).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing port");
      const stream = (key: string) => fetch(`http://127.0.0.1:${address.port}/api/orders/${order_id}/stream`,
        { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(5000) });
      expect((await stream(other.token)).status).toBe(404);
      const response = await stream(token);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      expect((await cancelOrder(db, id, { order_id })).refunded_amount).toBe(383);
      const body = await response.text();
      expect(body).toContain("PLACED");
      expect(body).toContain("CANCELLED");
      expect((await trackOrder(db, id, { order_id })).status).toBe("CANCELLED");
    } finally {
      server.close();
    }
  }, 10000);

  it("rejects late cancellation even without prior tracking", async () => {
    const { id } = await account();
    await addToCart(db, id, dosa);
    const { confirmation_id } = await previewOrder(db, id);
    const result = await placeOrder(db, id, { confirmation_id });
    if (result.status !== "PLACED") throw new Error("Expected placement");
    await db.update(orders).set({ placed_at: new Date(Date.now() - 160000) }).where(eq(orders.id, result.order_id));
    await expect(cancelOrder(db, id, { order_id: result.order_id })).rejects.toThrow("ORDER_NOT_CANCELLABLE");
    expect((await trackOrder(db, id, { order_id: result.order_id })).status).toBe("DELIVERED");
  });
});
