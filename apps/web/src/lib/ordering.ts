import type { Cart, Dish, Limits, Preview } from "./menu";

export type Choice = Pick<Dish, "id" | "name" | "restaurantId" | "limits">;
export type Command = {
  items?: { query: string; quantity: number }[];
  best?: boolean;
  pick?: boolean;
  cheaper?: boolean;
  savoury?: boolean;
  choicePrice?: number;
  replaceQuery?: string;
  action?:
    | "swap"
    | "clarify"
    | "search"
    | "add"
    | "set"
    | "increase"
    | "decrease"
    | "remove"
    | "cart"
    | "checkout";
  quantity?: number;
  position?: number;
  checkout?: boolean;
  query: string;
  secondQuery?: string;
  restaurant?: string;
  cheapest?: boolean;
  another?: boolean;
  both?: boolean;
  cuisine: string;
  limits: Limits;
  question: string;
};

// Only a standalone approval of the most recent preview can reach placement.
export function isApproval(text: string) {
  return /^(?:yes(?:,? (?:please|confirm|place (?:it|the order|my order)))?|confirm|haan|haan? ji)[.!]*$/i.test(
    text.trim(),
  );
}

export function bill(cart: Cart) {
  return [
    cart.restaurant?.name,
    ...cart.items.map((i) => i.quantity + " × " + i.name + " · ₹" + i.line_total),
    "Subtotal ₹" + cart.subtotal + " · Delivery ₹" + cart.delivery_fee,
    "Total ₹" + cart.total + " · " + cart.eta_minutes + " min",
  ].join("\n");
}

export function reviewText(preview: Preview, budget: number) {
  return [
    preview.second ? "One more confirmation for orders above ₹2,000" : "Review your order",
    bill(preview),
    "Deliver to " + preview.delivery_address,
    preview.exceeds_budget
      ? "This exceeds your usual ₹" + budget + " budget. Confirming approves this total."
      : "",
    preview.second
      ? "Type “yes” again to place this order, or “no” to stop."
      : "Type “yes” to confirm, or “no” to stop.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function resolveLine<T extends { name: string }>(items: T[], query: string, position?: number) {
  if (position !== undefined) return items[position - 1];
  const name = query.toLowerCase().trim();
  const exact = items.filter((i) => i.name.toLowerCase() === name);
  const matches = exact.length ? exact : items.filter((i) => i.name.toLowerCase().includes(name));
  return matches.length === 1 ? matches[0] : undefined;
}

export function nextQuantity(command: Command, current: number) {
  const n = command.quantity;
  switch (command.action) {
    case "remove":
      return 0;
    case "set":
      return n;
    case "increase":
      return n === undefined ? undefined : current + n;
    case "decrease":
      return n === undefined ? undefined : current - n;
    case "add":
      return current + (n ?? 1);
  }
}
