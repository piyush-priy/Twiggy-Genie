import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { avg, getTableColumns, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { z } from "zod";
import { city, dishes, restaurants, vegType } from "./schema.js";

const restaurant = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string(),
  city: z.enum(city.enumValues),
  cuisine: z.string(),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
}).strict();

const dish = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: restaurant.shape.id,
  name: z.string(),
  veg_type: z.enum(vegType.enumValues),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string().trim().toLowerCase()),
  price: z.number().int(),
  prep_minutes: z.number().int(),
  rating: z.number(),
}).strict();

async function readDataset(name: string) {
  const file = new URL(`../../../../data/${name}.json`, import.meta.url);
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

function updates(table: typeof restaurants | typeof dishes) {
  return Object.fromEntries(
    Object.keys(getTableColumns(table))
      .filter(column => column !== "id")
      .map(column => [column, sql`excluded.${sql.identifier(column)}`]),
  );
}

function verifyRows(expected: { id: string }[], actual: { id: string }[]) {
  const rows = new Map(actual.map(row => [row.id, row]));
  for (const row of expected) {
    if (!isDeepStrictEqual(rows.get(row.id), row)) {
      throw new Error(`Catalogue mismatch at ${row.id}`);
    }
  }
  if (rows.size !== expected.length) throw new Error("Unexpected catalogue size");
}

export async function checkCatalogue(db: PostgresJsDatabase, seed: boolean) {
  const places = restaurant.array().length(120).parse(await readDataset("restaurants"));
  const menu = dish.array().length(3000).parse(await readDataset("dishes"));
  const counts = new Map<string, number>();
  for (const item of menu) {
    counts.set(item.restaurant_id, (counts.get(item.restaurant_id) ?? 0) + 1);
  }
  if (places.some(place => counts.get(place.id) !== 25)) {
    throw new Error("Expected 25 dishes per restaurant");
  }

  return db.transaction(async tx => {
    if (seed) {
      await tx.insert(restaurants).values(places).onConflictDoUpdate({
        target: restaurants.id, set: updates(restaurants),
      });
      for (let offset = 0; offset < menu.length; offset += 500) {
        await tx.insert(dishes).values(menu.slice(offset, offset + 500)).onConflictDoUpdate({
          target: dishes.id, set: updates(dishes),
        });
      }
    }

    verifyRows(places, await tx.select().from(restaurants));
    verifyRows(menu, await tx.select().from(dishes));
    const centroids = await tx.select({
      city: restaurants.city,
      lat: avg(restaurants.lat),
      lng: avg(restaurants.lng),
    }).from(restaurants).groupBy(restaurants.city);
    if (centroids.length !== 6) throw new Error("Expected six cities");
    return `Verified ${places.length} restaurants, ${menu.length} dishes and ${centroids.length} city centroids.`;
  });
}
