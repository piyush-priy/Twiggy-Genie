export const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export const diets = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "All dishes" };
export const allergyLabels = {
  peanut: "Peanuts",
  tree_nut: "Tree nuts",
  gluten: "Gluten",
  soy: "Soy",
  dairy: "Dairy",
  egg: "Egg",
  shellfish: "Shellfish",
};

export type Profile = {
  account_type: "registered" | "guest" | "evaluation";
  id: string;
  email: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: keyof typeof diets;
  allergens: string[];
  budget: number;
};
export type Limits = {
  diet?: Profile["diet"];
  exclude_allergens?: string[];
  max_total?: number;
  min_spice?: number;
  max_spice?: number;
  max_eta?: number;
};
export type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
};
export type RestaurantMatch = Restaurant & {
  estimated_eta_minutes: number;
  matching_dishes_count: number;
};
export type RestaurantMenu = { restaurant: Restaurant; dishes: Dish[] };
export type Dish = {
  id: string;
  name: string;
  price: number;
  rating: number;
  veg_type: "veg" | "egg" | "nonveg";
  eta_minutes: number;
  spice_level: number;
  allergens: string[];
  jain_friendly: boolean;
  restaurant: string;
  restaurantId: string;
  restaurantCity: string;
  cuisine: string;
  limits?: Limits;
};
export type Cart = {
  constraints?: Limits;
  items: { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  restaurant: Restaurant | null;
  item_count: number;
  cart_version: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  exceeds_budget: boolean;
};
export type Preview = Cart & {
  delivery_address: string;
  requires_high_value_confirm: boolean;
  second?: boolean;
  review: string;
};
export type Order = {
  items: Cart["items"];
  subtotal: number;
  delivery_fee: number;
  delivery_address: string;
  city: string;
  order_id: string;
  status: string;
  total: number;
  restaurant_name: string;
  placed_at: string;
};
export type Trace = { name: string; detail: string };
export type SearchContext = {
  query: string;
  secondQuery?: string;
  cheapest: boolean;
  excluded: string[];
  total?: number;
  selectedId?: string;
  unitPrice?: number;
  alternatives?: boolean;
};
export type Message = {
  question?: string;
  text: string;
  from: "me" | "genie";
  dishes?: Dish[];
  search?: SearchContext;
  trace?: Trace[];
  pendingAdd?: { quantity: number; checkout: boolean };
};

export function photoIndex(name: string) {
  return [
    /paneer butter|kadai paneer/i,
    /dosa/i,
    /noodles/i,
    /pav bhaji/i,
    /gulab jamun/i,
    /pani puri/i,
    /biryani/i,
    /idli/i,
    /chilli paneer/i,
  ].findIndex((pattern) => pattern.test(name));
}

export function curated(dishes: Dish[]) {
  const seen = new Set<number>();
  return [...dishes]
    .sort(
      (a, b) =>
        photoIndex(a.name) - photoIndex(b.name) ||
        Number(a.name.includes("(")) - Number(b.name.includes("(")) ||
        b.rating - a.rating,
    )
    .filter((d) => {
      const index = photoIndex(d.name);
      if (index < 0 || seen.has(index)) return false;
      seen.add(index);
      return true;
    });
}
