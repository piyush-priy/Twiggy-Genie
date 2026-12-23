import { expect, it, vi } from "vitest";
import { findPair } from "../src/lib/backend";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

const restaurants = [
  { id: "R009", rating: 4.7, prices: [409, 409] },
  { id: "R033", rating: 4.3, prices: [231, 184] },
  { id: "R105", rating: 3.5, prices: [228, 228] },
];
const tools = {
  close: async () => {},
  async call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    if (name === "search_restaurants") return { restaurants } as T;
    const restaurant = restaurants.find((r) => r.id === args.restaurant_id)!;
    return {
      restaurant,
      dishes: restaurant.prices.map((price, i) => ({
        id: String(i),
        price,
        name: i ? "Jeera Rice" : "Kadai Paneer",
        rating: 4,
      })),
    } as T;
  },
};

it("compares full meal prices independently of rating and honors exclusions and branches", async () => {
  const pair = (selection: Parameters<typeof findPair>[4]) =>
    findPair(tools, {}, "kadai paneer", "jeera rice", selection);
  expect((await pair({ cheapest: true }))?.total).toBe(455);
  expect((await pair({ cheapest: true, excluded: ["R033"] }))?.total).toBe(496);
  expect((await pair({ cheapest: true, restaurantId: "R009" }))?.total).toBe(818);
  expect(await pair({ restaurantId: "R099" })).toBeUndefined();
});
