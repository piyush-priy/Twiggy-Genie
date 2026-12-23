import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { cookies } from "next/headers";
import { z } from "zod";
import type { Dish, Limits, Restaurant, RestaurantMatch, RestaurantMenu, Trace } from "./menu";

export const origin = process.env.API_ORIGIN || "http://localhost:4000";
export const cookieName = "twiggy-session";
export const cookieSettings = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  secure: process.env.NODE_ENV === "production",
  maxAge: 86400,
};
export class ApiError extends Error {
  constructor(
    code: string,
    public fields: string[] = [],
  ) {
    super(code);
  }
}

export const preferences = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  exclude_allergens: z.array(z.string()).optional(),
  max_total: z.number().int().nonnegative().optional(),
  max_eta: z.number().int().nonnegative().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
});

export async function api<T>(
  path: string,
  token?: string,
  body?: unknown,
  method = body ? "POST" : "GET",
): Promise<T> {
  const res = await fetch(origin + "/api/" + path, {
    method,
    cache: "no-store",
    body: body ? JSON.stringify(body) : undefined,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
  });
  const data = res.status === 204 ? {} : await res.json();
  if (!res.ok) throw new ApiError(data.error ?? "REQUEST_FAILED", data.fields);
  return data;
}

export async function session() {
  const token = (await cookies()).get(cookieName)?.value;
  if (!token) throw new ApiError("UNAUTHORIZED");
  return token;
}

export async function connect(token: string, onTrace?: (trace: Trace) => void) {
  const client = new Client({ name: "twiggy-genie", version: "0.1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }),
  );
  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    if (result.isError || !result.structuredContent) {
      const first = result.content[0];
      let code = "INVALID_INPUT";
      if (first?.type === "text" && first.text.startsWith("{"))
        code = JSON.parse(first.text).error_code || code;
      onTrace?.({ name, detail: "Blocked" });
      throw new ApiError(code);
    }
    const data = result.structuredContent;
    let detail = "Done";
    if (Array.isArray(data.restaurants)) detail = data.restaurants.length + " restaurants";
    if (Array.isArray(data.dishes)) detail = data.dishes.length + " dishes";
    if (typeof data.total === "number") detail = "₹" + data.total;
    onTrace?.({ name, detail });
    return data as T;
  }
  return { call, close: () => client.close() };
}

export async function restaurantMenu(
  tools: Awaited<ReturnType<typeof connect>>,
  restaurantId: string,
  limits: Limits = {},
): Promise<RestaurantMenu> {
  const { restaurant, dishes } = await tools.call<{
    restaurant: Restaurant;
    dishes: Omit<Dish, "restaurant" | "restaurantId" | "restaurantCity" | "cuisine" | "limits">[];
  }>("get_menu", { restaurant_id: restaurantId, ...limits, safe_only: true });
  return {
    restaurant,
    dishes: dishes.map((d) => ({
      ...d,
      restaurant: restaurant.name,
      restaurantId: restaurant.id,
      restaurantCity: restaurant.city,
      cuisine: restaurant.cuisine,
      limits,
    })),
  };
}

type Selection = {
  restaurantId?: string;
  excluded?: string[];
  cheapest?: boolean;
  savoury?: boolean;
  exhaustive?: boolean;
};

function eligible(place: RestaurantMatch, selection: Selection) {
  return (
    (!selection.restaurantId || place.id === selection.restaurantId) &&
    !selection.excluded?.includes(place.id)
  );
}

export function deliveredPrice(subtotal: number) {
  return subtotal + (subtotal < 500 ? 40 : 0);
}

// Search one term, then check the same menus for the other dish.
export async function findPair(
  tools: Awaited<ReturnType<typeof connect>>,
  limits: Limits,
  first: string,
  second: string,
  selection: Selection = {},
  quantity = 1,
) {
  const { restaurants } = await tools.call<{ restaurants: RestaurantMatch[] }>("search_restaurants", {
    ...limits,
    query: first,
    limit: 25,
  });
  const places = restaurants.filter((r) => eligible(r, selection));
  const menus = await Promise.all(places.map((r) => restaurantMenu(tools, r.id, limits)));
  const options = menus.flatMap(({ restaurant, dishes }) => {
    const matching = (term: string) =>
      dishes.filter((d) => d.name.toLowerCase().includes(term.toLowerCase()));
    return matching(first).flatMap((a) =>
      matching(second).flatMap((b) => {
        if (a.id === b.id) return [];
        const subtotal = (a.price + b.price) * quantity;
        const total = deliveredPrice(subtotal);
        if (total > (limits.max_total ?? Infinity)) return [];
        return [{ dishes: [a, b], rating: restaurant.rating, score: a.rating + b.rating, total }];
      }),
    );
  });
  return options.sort((a, b) =>
    selection.cheapest
      ? a.total - b.total || a.dishes[0]!.restaurantId.localeCompare(b.dishes[0]!.restaurantId)
      : b.rating - a.rating || b.score - a.score || a.total - b.total,
  )[0];
}

export async function catalogue(
  tools: Awaited<ReturnType<typeof connect>>,
  limits: Limits = {},
  query = "",
  cuisine = "",
  selection: Selection = {},
) {
  const search = await tools.call<{ restaurants: RestaurantMatch[] }>("search_restaurants", {
    ...limits,
    query,
    cuisine,
    limit: 25,
  });
  // Keep every matching restaurant. Only sample menus for the featured dishes.
  const unique = new Map<string, RestaurantMatch>();
  for (const place of search.restaurants) {
    if (!eligible(place, selection)) continue;
    if (selection.savoury && place.cuisine === "Desserts") continue;
    const key =
      query || cuisine || selection.cheapest || selection.exhaustive ? place.id : place.cuisine;
    if (!unique.has(key)) unique.set(key, place);
  }
  const menus = await Promise.all(
    [...unique.values()]
      .slice(0, query || selection.cheapest || selection.exhaustive ? 25 : 7)
      .map(async (place) => {
        const menu = await restaurantMenu(tools, place.id, limits);
        const matches = (s: string) => s.toLowerCase().includes(query.toLowerCase());
        return menu.dishes.filter((d) => !query || [d.name, place.name, place.cuisine].some(matches));
      }),
  );
  return {
    restaurants: search.restaurants,
    dishes: menus
      .flat()
      .sort((a, b) =>
        selection.cheapest ? deliveredPrice(a.price) - deliveredPrice(b.price) : b.rating - a.rating,
      ),
  };
}
