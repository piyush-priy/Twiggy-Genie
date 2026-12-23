import type { Cart, Dish, Limits, Preview } from "./menu";

export type Choice = Pick<Dish, "id" | "name" | "restaurantId" | "limits">;
export type Command = {
  items?: { query: string; quantity: number }[];
  action?: "search" | "add" | "set" | "increase" | "decrease" | "remove" | "cart" | "checkout";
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

const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
function number(word: string) {
  return /^\d{1,3}$/.test(word) ? Number(word) : words.indexOf(word);
}

// The most common follow-ups need neither a network call to Gemini nor a guess.
export function simpleCommand(text: string): Command | undefined {
  const s = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .replace(/^please /, "")
    .replace(/ please$/, "");
  const base = { query: "", cuisine: "", question: "", limits: {} };
  if (
    /^(?:(?:can|could|would) you )?(?:please )?add (?:them both|both(?: of (?:them|these|those)| dishes| items)?)(?: (?:on|to|in|into) (?:the |my )?cart)?$/.test(
      s,
    )
  )
    return { ...base, action: "add", both: true };
  if (
    /^(?:check ?out|(?:place|review|preview|confirm) (?:the |my |this )?order|order (?:it|now)|proceed to checkout)$/.test(
      s,
    )
  )
    return { ...base, action: "checkout" };
  if (/^(?:(?:view|show|show me|open) )?(?:my |the )?cart$/.test(s)) return { ...base, action: "cart" };
  const ordinal = s.match(
    /^add (?:the )?(first|second|third|fourth|fifth|sixth|\d{1,2}(?:st|nd|rd|th)|(?:item|dish) \d{1,2})(?: one| item| dish)?(?: to (?:my |the )?cart)?$/,
  );
  if (ordinal) {
    const pos = ["first", "second", "third", "fourth", "fifth", "sixth"].indexOf(ordinal[1]!) + 1;
    return { ...base, action: "add", position: pos || Number(ordinal[1]!.replace(/\D/g, "")) };
  }
  const count = s.match(
    /^(make it|make that|set (?:the )?quantity to|change (?:the )?quantity to|increase by|decrease by|add|remove) (\w+)(?: more)?$/,
  );
  if (count && number(count[2]!) >= 0) {
    const action = /^(increase|add)/.test(s)
      ? "increase"
      : /^(decrease|remove)/.test(s)
        ? "decrease"
        : "set";
    return { ...base, action, quantity: number(count[2]!) };
  }
  if (/^remove (it|that|this)$/.test(s)) return { ...base, action: "remove" };
  if (/^add (it|this|that)( to (my |the )?cart)?$/.test(s))
    return { ...base, action: "add", quantity: 1 };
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
