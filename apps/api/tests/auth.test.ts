import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { carts, orderPreviews, sessions, users } from "../src/db/schema.js";
import { tokenHash } from "../src/services/auth.js";
import { addToCart, viewCart } from "../src/services/cart.js";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

it.skipIf(!process.env.DATABASE_URL)("checks the HTTP session lifecycle and profile isolation", async () => {
  const client = postgres(process.env.DATABASE_URL!, { max: 1, connect_timeout: 5 });
  const rollback = new Error("Discard temporary test rows");
  try {
    await drizzle(client).transaction(async tx => {
      const server = createApp(tx, true).listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test port");
        const base = `http://127.0.0.1:${address.port}/api`;
        async function send(path: string, status: number, body?: object, token?: string) {
          const response = await fetch(base + path, {
            method: body ? (path === "/me" ? "PATCH" : "POST") : "GET",
            headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
            body: JSON.stringify(body),
          });
          expect(response.status, path).toBe(status);
          return status === 204 ? null : response.json();
        }
        const profile = { city: "Bengaluru", diet: "veg", allergens: ["Peanuts"], budget: 375 };
        const credentials = { email: randomUUID() + "@example.invalid", password: randomUUID() };
        const input = { ...profile, ...credentials, address: "Test address", lat: 13, lng: 77 };
        await send("/me", 401);
        await send("/me", 401, undefined, "invalid");
        await send("/auth/signup", 400, { ...input, lat: 92 });
        const addressOnly = { ...profile, email: randomUUID()+"@example.invalid", password: randomUUID(), address: "Sample road" };
        const invalid = await send("/auth/signup", 400, { ...addressOnly, password:"short", budget:-1 });
        expect(invalid.fields.sort()).toEqual(["budget","password"]);
        await send("/auth/signup", 400, { ...addressOnly, lat:13 });
        const automatic = await send("/auth/signup", 201, addressOnly);
        expect(automatic.user.address).toBe(addressOnly.address);
        const moved = await send("/me", 200, {city:"Pune",address:"New address"},automatic.token);
        expect(moved.city).toBe("Pune");
        expect(moved.lat).not.toBe(automatic.user.lat);
        const { user, token } = await send("/auth/signup", 201, input);
        expect(user).not.toHaveProperty("password_hash");
        const [account] = await tx.select().from(users).where(eq(users.id, user.id));
        expect(account?.password_hash).toMatch(/^scrypt-v1:/);
        await send("/auth/signup", 409, input);
        await send("/auth/login", 401, { ...credentials, password: randomUUID() });
        const login = await send("/auth/login", 200, credentials);
        expect(login.user.id).toBe(user.id);
        expect(login.token).not.toBe(token);
        expect((await send("/me", 200, undefined, login.token)).account_type).toBe("registered");
        const guest = await send("/auth/guest", 201, profile);
        const guestProfile = await send("/me", 200, undefined, guest.token);
        expect(guestProfile.account_type).toBe("guest");
        await send("/me", 401, undefined, guest.token.replace("twg_", "twg_eval_"));
        await send("/auth/claim-cart",403,{guest_token:token},guest.token);
        await addToCart(tx, guestProfile.id, { dish_id: "D0001", quantity: 1 });
        const claim = (guest_token: string) => send("/auth/claim-cart", 200, { guest_token }, login.token);
        expect(await claim(guest.token)).toEqual({ outcome: "moved" });
        await send("/me", 401, undefined, guest.token);
        expect((await viewCart(tx, user.id)).item_count).toBe(1);
        const another = await send("/auth/guest", 201, profile);
        const anotherProfile = await send("/me", 200, undefined, another.token);
        await addToCart(tx, anotherProfile.id, { dish_id: "D0001", quantity: 2 });
        expect(await claim(another.token)).toEqual({ outcome: "existing" });
        expect((await viewCart(tx, user.id)).item_count).toBe(1);

        await send("/eval/token", 400, { ...profile, diet: "invalid" });
        const first = await send("/eval/token", 201, profile);
        const publicServer = createApp(tx).listen(0, "127.0.0.1");
        await once(publicServer, "listening");
        try {
          const addr = publicServer.address();
          if (!addr || typeof addr === "string") throw new Error("Missing public port");
          const url = `http://127.0.0.1:${addr.port}`;
          expect((await fetch(url + "/api/eval/token", { method:"POST" })).status).toBe(404);
          const headers = { Authorization: "Bearer " + first.token };
          expect((await fetch(url + "/mcp", { method:"POST", headers })).status).toBe(401);
          expect((await fetch(url + "/api/me", { headers })).status).toBe(401);
        } finally {
          publicServer.close();
        }
        expect(Object.keys(first)).toEqual(["token"]);
        const second = await send("/eval/token", 201, profile);
        const me = await send("/me", 200, undefined, first.token);
        expect(automatic.user.lat).toBeCloseTo(me.lat);
        expect(automatic.user.lng).toBeCloseTo(me.lng);
        expect(me.account_type).toBe("evaluation");
        expect(me).toMatchObject({ ...profile, allergens: ["peanut"], lat: expect.any(Number), lng: expect.any(Number) });
        const other = await send("/me", 200, undefined, second.token);
        expect(other.id).not.toBe(me.id);
        expect(other.lat).toBe(me.lat);
        const basic = await send("/eval/token", 201, { city: "Delhi", diet: "jain" });
        expect(await send("/me", 200, undefined, basic.token)).toMatchObject({ budget: 500, allergens: [] });
        await send("/me", 400, { id: other.id, budget: 10 }, first.token);
        await send("/me", 400, { address: "No coordinates" }, first.token);
        const [cart] = await tx.insert(carts).values({ user_id: me.id }).returning();
        const confirmation = randomUUID();
        await tx.insert(orderPreviews).values({
          confirmation_id: confirmation, user_id: me.id, cart_id: cart!.id, cart_version: 0,
          profile_version: 0, items_snapshot: [], restaurant_id: "R001", city: me.city,
          address: me.address, lat: me.lat, lng: me.lng, subtotal: 343, delivery_fee: 40,
          total: 383, eta_minutes: 25, requires_high_value_confirm: false,
          expires_at: new Date(Date.now() + 600000),
        });
        expect(await send("/me", 200, { budget: 600 }, first.token))
          .toMatchObject({ budget: 600, profile_version: 1, allergens: ["peanut"] });
        const [preview] = await tx.select().from(orderPreviews).where(eq(orderPreviews.confirmation_id, confirmation));
        expect(preview?.invalidated_at).toBeInstanceOf(Date);
        expect(await send("/me", 200, undefined, second.token)).toEqual(other);
        await send("/auth/logout", 204, {}, token);
        await send("/me", 401, undefined, token);
        await send("/me", 200, undefined, login.token);
        await tx.update(sessions).set({ expires_at: new Date(0) }).where(eq(sessions.token_hash, tokenHash(login.token)));
        await send("/me", 401, undefined, login.token);
      } finally {
        server.close();
      }
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    await client.end();
  }
}, 30000);
