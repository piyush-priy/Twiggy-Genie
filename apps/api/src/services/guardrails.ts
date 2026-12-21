import type { dishes, restaurants, users } from "../db/schema.js";

type DietaryProfile = Pick<typeof users.$inferSelect, "diet" | "allergens">;
type Dish = Pick<typeof dishes.$inferSelect, "veg_type" | "jain_friendly" | "allergens">;
type Restaurant = Pick<typeof restaurants.$inferSelect, "is_open">;

const aliases = new Map([
  ["peanuts", "peanut"], ["groundnut", "peanut"], ["groundnuts", "peanut"],
  ["tree_nuts", "tree_nut"], ["treenut", "tree_nut"], ["treenuts", "tree_nut"],
  ["eggs", "egg"], ["milk", "dairy"], ["soya", "soy"], ["soybean", "soy"],
  ["soybeans", "soy"], ["shell_fish", "shellfish"],
]);

export function normalizeAllergens(values: string[]) {
  const names = values.map(value => {
    const name = value.trim().toLowerCase().replace(/[\s_-]+/g, "_");
    return aliases.get(name) ?? name;
  });
  return [...new Set(names)];
}

const knownAllergens = new Set(["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"]);

export function checkAllergens(exclusions: string[], ingredients: string[]) {
  const dishAllergens = new Set(normalizeAllergens(ingredients));
  const requested = normalizeAllergens(exclusions);
  const conflicts = requested.filter(name => dishAllergens.has(name));
  const unknown = requested.filter(name => !knownAllergens.has(name));
  if (conflicts.length) return { code: "ALLERGEN_VIOLATION", allergens: conflicts } as const;
  if (unknown.length) return { code: "ALLERGEN_CLARIFICATION_REQUIRED", allergens: unknown } as const;
  return null;
}

export function checkDiet(diet: DietaryProfile["diet"], dish: Pick<Dish, "veg_type" | "jain_friendly">) {
  switch (diet) {
    case "jain": return dish.veg_type === "veg" && dish.jain_friendly;
    case "veg": return dish.veg_type === "veg";
    case "eggetarian": return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg": return true;
  }
}

export function checkRestaurantOpen(restaurant: Restaurant) {
  return restaurant.is_open === true;
}

// A null result means all applicable checks passed.
export function checkDish(profile: DietaryProfile, dish: Dish, restaurant: Restaurant) {
  if (!checkRestaurantOpen(restaurant)) return { code: "RESTAURANT_CLOSED" } as const;
  if (!checkDiet(profile.diet, dish)) return { code: "DIET_VIOLATION" } as const;
  return checkAllergens(profile.allergens, dish.allergens);
}
