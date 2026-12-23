import type { Dish, RestaurantMatch, SearchContext } from "./menu";
export function cheaperOptions(dishes: Dish[], price: number) {
  // Keep one unambiguous choice per restaurant, breaking equal prices by dish rating.
  const seen = new Set<string>();
  return dishes
    .filter((d) => d.price < price)
    .sort((a, b) => a.price - b.price || b.rating - a.rating)
    .filter((d) => {
      if (seen.has(d.restaurantId)) return false;
      seen.add(d.restaurantId);
      return true;
    })
    .slice(0, 6);
}

function normalize(value: string) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function requestedPlace(text: string, hint?: string) {
  if (!hint) return "";
  const name = normalize(hint);
  const words = " " + normalize(text) + " ";
  // Verify the extracted branch against the user's own words before matching a menu.
  if (!words.includes(" " + name + " ")) return "";
  const suffix = words.split(" " + name + " ")[1]?.match(/^\d+\b/);
  return suffix && !/\d$/.test(name) ? name + " " + suffix[0] : name;
}

export function resolvePlace(places: RestaurantMatch[], name: string) {
  const exact = places.filter((p) => normalize(p.name) === name);
  if (exact.length) return exact;
  // Match a missing branch number only when the base restaurant name matches.
  return places.filter((p) => normalize(p.name).replace(/ \d+$/, "") === name);
}
