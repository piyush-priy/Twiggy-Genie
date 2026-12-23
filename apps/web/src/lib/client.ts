import type { Cart, Dish, Order, Preview, Profile, RestaurantMatch } from "./menu";

const errors: Record<string, string> = {
  EMAIL_IN_USE: "That email is already registered.",
  INVALID_CREDENTIALS: "Please check your email and password.",
  CATALOGUE_UNAVAILABLE: "Delivery estimates for this city are unavailable. Please try again later.",
  INVALID_INPUT: "Please check the details you entered.",
  BUDGET_EXCEEDED: "This would exceed the spending limit for this cart.",
  EMPTY_CART: "Your cart is empty. Which dish would you like?",
  ETA_EXCEEDED: "This dish takes longer than your delivery limit.",
  SPICE_VIOLATION: "This dish is outside your spice range.",
  ALLERGEN_VIOLATION: "This dish contains an allergen you avoid.",
  DIET_VIOLATION: "This dish doesn’t fit your diet.",
  CITY_MISMATCH:
    "This restaurant doesn’t deliver to your saved city. Choose a restaurant in your delivery city.",
  RESTAURANT_UNAVAILABLE:
    "This restaurant is no longer available in your city. Refresh to update the list.",
  ORDER_NOT_CANCELLABLE: "This order can no longer be cancelled.",
  CART_CHANGED: "Your cart has changed. Refresh before continuing.",
  CONFIRMATION_EXPIRED: "Your preview expired. Review your cart again.",
  PREVIEW_STALE: "Your order has changed. Review your cart again.",
  UNAUTHORIZED: "Your session expired. Refresh to start again.",
  SIGN_IN_REQUIRED: "Please sign in or create an account to check out.",
  UNAVAILABLE: "Can’t reach Twiggy. Check that the API is running.",
  VOICE_FAILED: "The recording couldn’t be sent. Please try again or type your request.",
};

export class RequestError extends Error {
  constructor(
    public code: string,
    public fields: string[] = [],
  ) {
    super(errors[code] ?? "Please try again or adjust your selection.");
  }
}

export async function request<T>(action: string, input: object = {}): Promise<T> {
  const response = await fetch("/api/genie", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, input }),
  });
  const result = await response.json();
  if (!response.ok) throw new RequestError(result.error, result.fields);
  return result;
}

export type HomeData = {
  orders: Order[];
  profile: Profile;
  dishes: Dish[];
  restaurants: RestaurantMatch[];
  cart: Cart;
  cartNotice?: string;
};
export type Receipt = {
  second?: boolean;
  cart: Cart;
  order: Pick<Order, "order_id" | "placed_at" | "status" | "total">;
};
export type Review = { preview: Preview };
export function readLocal<T>(key: string, fallback: T) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
