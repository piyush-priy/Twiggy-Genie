import type { Dish, RestaurantMatch, SearchContext } from "./menu";
import type { Command } from "./ordering";

export function byPrice(text: string) {
  return /\b(cheap(?:est|er)?|low(?:est|er) price|least expensive|affordable|inexpensive|too expensive|pretty expensive|ignore ratings?|don['’]?t care about ratings?)\b/i.test(
    text,
  );
}

export function anotherPlace(text: string) {
  return /\b(another|other|different|cheaper|alternative)\s+(?:restaurant|place|option|one)s?\b/i.test(
    text,
  );
}

export function bestRequest(text: string) {
  return (
    /\b(best|highest[- ]rated|top[- ]rated)\b/i.test(text) &&
    /\b(find|get|add|pick|choose|order|bring|want|give)\b/i.test(text) &&
    !/\b(not|never|don['’]?t|do not|compare|show|list|options|restaurants?|places?|suggestions|without adding)\b/i.test(
      text,
    )
  );
}

export function choicePrice(text: string) {
  const match = text.match(
    /(?:₹|\brs\.?\s*|inr\s*|price(?: of)?\s+|priced at\s+|for\s+|at\s+)\s*(\d{1,5})\b|\b(\d{1,5})\s*(?:rupees|rs\b|inr\b)/i,
  );
  return match ? Number(match[1] ?? match[2]) : undefined;
}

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

// A remembered result supplies the dish names, never a new spending limit.
export function repeatSearch(last: SearchContext): Command {
  return {
    action: "search",
    query: last.query,
    secondQuery: last.secondQuery,
    cheapest: last.cheapest,
    another: true,
    cuisine: "",
    limits: {},
    question: "",
  };
}

function normalize(value: string) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function requestedPlace(text: string, hint?: string) {
  // Seeded restaurants have a numbered branch. Preserve it even when the model drops it.
  const branch = text.match(
    /\b(?:from|at)\s+(?:the\s+)?(?:restaurant\s+)?([a-z]+(?: [a-z]+){0,3}\s+#?\d{1,3})\b/i,
  );
  if (branch && !/\b(?:under|within|below|for|add|to|in|by|than|budget|price|of)\b/i.test(branch[1]!))
    return normalize(branch[1]!);
  if (hint && (" " + normalize(text) + " ").includes(" " + normalize(hint) + " "))
    return normalize(hint);
  const unnumbered = text.match(/\bfrom\s+([a-z]+ [a-z]+)(?:\s+please)?[.?!]*$/i);
  if (
    unnumbered &&
    !/\b(any|some|a|the|this|that|other|another|different|good|restaurants?|nearby|there|my|here|these|those|same)\b/i.test(
      unnumbered[1]!,
    )
  )
    return normalize(unnumbered[1]!);
  return "";
}

export function resolvePlace(places: RestaurantMatch[], name: string) {
  const exact = places.filter((p) => normalize(p.name) === name);
  if (exact.length) return exact;
  // Match a missing branch number only when the base restaurant name matches.
  return places.filter((p) => normalize(p.name).replace(/ \d+$/, "") === name);
}
