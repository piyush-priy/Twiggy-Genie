import type { Cart, Dish, Limits, RestaurantMatch } from "./menu";
import type { Command } from "./ordering";

type Line = NonNullable<Command["items"]>[number];
type Tools = { call<T>(name: string, args?: Record<string, unknown>): Promise<T> };
export function dishName(name: string) {
  return name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b(chana|channa|chole|chhole) bhatur[ae]\b/g, "chole bhature")
    .replace(/\bkadhai\b/g, "kadai");
}

export function avoidPeanut(text: string) {
  return (
    /\b(peanuts?|groundnuts?)\b/i.test(text) &&
    /\b(allerg\w*|avoid|without|free|exclude|no|not|cannot|can't)\b/i.test(text)
  );
}

function menuOptions(dishes: Dish[], term: string) {
  const base = (d: Dish) => dishName(d.name).split(" (")[0]!;
  const exact = dishes.filter((d) => base(d) === term || dishName(d.name) === term);
  if (exact.length) return exact;
  const matches = dishes.filter((d) => base(d).includes(term));
  return new Set(matches.map(base)).size === 1 ? matches : [];
}

// All reads use the same MCP profile. The single write validates all prices and restrictions again.
export async function addMeal(
  tools: Tools,
  cart: Cart,
  requested: Line[],
  filters: Limits,
  restaurantId?: string,
  cheapest = false,
) {
  const unchanged = (text: string) => ({ text: text + " Your cart is unchanged." });
  if (cart.restaurant && restaurantId && restaurantId !== cart.restaurant.id)
    return unchanged(
      "Your cart is from " + cart.restaurant.name + ". A single order can only use one restaurant.",
    );
  const amounts = new Map<string, number>();
  for (const item of requested) {
    const key = dishName(item.query);
    amounts.set(key, (amounts.get(key) ?? 0) + item.quantity);
  }
  if (amounts.size > 12) return unchanged("I can add up to 12 different dishes in one request.");
  const terms = Array.from(amounts.keys());
  const fixed = cart.restaurant?.id ?? restaurantId;
  const places = fixed
    ? [{ id: fixed }]
    : (
        await tools.call<{ restaurants: RestaurantMatch[] }>("search_restaurants", {
          ...filters,
          query: terms[0],
          limit: 25,
        })
      ).restaurants;
  const menus = await Promise.all(
    places.map((place) =>
      tools.call<{ restaurant: RestaurantMatch; dishes: Dish[] }>("get_menu", {
        restaurant_id: place.id,
        ...filters,
        safe_only: true,
      }),
    ),
  );
  const candidates = menus.map(({ restaurant, dishes }) => {
    const missing: string[] = [];
    const selected = terms.flatMap((term) => {
      const options = menuOptions(dishes, term);
      const existing = options.filter((d) => cart.items.some((i) => i.dish_id === d.id));
      if (existing.length > 1) return [];
      const dish =
        existing[0] ??
        options.sort((a, b) =>
          cheapest || filters.max_total !== undefined
            ? a.price - b.price || b.rating - a.rating
            : b.rating - a.rating || a.price - b.price,
        )[0];
      if (!dish) {
        missing.push(term);
        return [];
      }
      return [{ dish, quantity: amounts.get(term)! }];
    });
    const subtotal = cart.subtotal + selected.reduce((sum, s) => sum + s.quantity * s.dish.price, 0);
    return { restaurant, missing, selected, total: subtotal + (subtotal < 500 ? 40 : 0) };
  });
  const complete = candidates.filter(
    (c) =>
      c.selected.length === terms.length &&
      new Set(c.selected.map((s) => s.dish.id)).size === terms.length,
  );
  const match = complete
    .filter((c) => c.total <= (filters.max_total ?? Infinity))
    .sort((a, b) =>
      cheapest ? a.total - b.total : b.restaurant.rating - a.restaurant.rating || a.total - b.total,
    )[0];
  if (!match) {
    if (complete.length)
      return unchanged("That meal exceeds the ₹" + filters.max_total + " spending limit.");
    const ceiling = filters.max_spice;
    if (
      cart.restaurant &&
      ceiling !== undefined &&
      ceiling < 5 &&
      terms.length === 1 &&
      cart.constraints?.max_spice === ceiling &&
      candidates[0]?.missing.length === 1
    ) {
      // Probe only the spice ceiling. Keep allergens, diet, delivery and budget filters.
      const { restaurant, dishes } = await tools.call<{ restaurant: RestaurantMatch; dishes: Dish[] }>(
        "get_menu",
        {
          ...filters,
          restaurant_id: cart.restaurant.id,
          max_spice: 5,
          safe_only: true,
        },
      );
      const quantity = amounts.get(terms[0]!)!;
      const candidate = menuOptions(dishes, terms[0]!)
        .filter((d) => {
          const subtotal = cart.subtotal + quantity * d.price;
          return (
            d.spice_level > ceiling &&
            subtotal + (subtotal < 500 ? 40 : 0) <= (filters.max_total ?? Infinity)
          );
        })
        .sort((a, b) => a.spice_level - b.spice_level || a.price - b.price || b.rating - a.rating)[0];
      if (restaurant.is_open && candidate) {
        const prompt =
          restaurant.name +
          " offers " +
          quantity +
          " × " +
          candidate.name +
          " for ₹" +
          quantity * candidate.price +
          ". Raise the spice limit from " +
          ceiling +
          "/5 to " +
          candidate.spice_level +
          "/5 for this order only and add it? " +
          (filters.exclude_allergens?.includes("peanut")
            ? "Peanuts stay excluded. "
            : "Your allergy restrictions stay in place. ") +
          "Reply “yes” to add it or “no” to keep your cart unchanged.";
        return {
          prompt,
          previousLevel: ceiling,
          edit: {
            dish_id: candidate.id,
            quantity,
            expected_cart_version: cart.cart_version,
            expected_restaurant_id: restaurant.id,
            approved_max_spice: candidate.spice_level,
            constraints: { ...filters, max_spice: candidate.spice_level },
          },
        };
      }
    }
    const closest = candidates.sort((a, b) => b.selected.length - a.selected.length)[0];
    if (closest && !closest.missing.length)
      return unchanged("I found overlapping dishes. Which exact menu items do you mean?");
    const limits = filters.max_spice !== undefined ? " (spice up to " + filters.max_spice + "/5)" : "";
    return unchanged(
      closest
        ? closest.restaurant.name +
            " has no matching " +
            closest.missing.join(", ") +
            " within your preferences" +
            limits +
            ". " +
            (fixed
              ? "Which other dish would you like from this restaurant?"
              : "Which dish would you like to change?")
        : "I couldn’t find " + terms[0] + " within your preferences. Which dish should I try instead?",
    );
  }
  const lines = match.selected.map(({ dish, quantity }) => ({
    dish_id: dish.id,
    quantity: quantity + (cart.items.find((i) => i.dish_id === dish.id)?.quantity ?? 0),
  }));
  const updated = await tools.call<Cart>("add_to_cart", {
    ...lines[0],
    ...(lines.length > 1 && { additional_items: lines.slice(1) }),
    expected_restaurant_id: match.restaurant.id,
    expected_cart_version: cart.cart_version,
    constraints: filters,
  });
  return { cart: updated };
}
