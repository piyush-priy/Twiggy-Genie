import { describe, expect, it } from "vitest";
import { checkDiet, checkDish, checkAllergens } from "../src/services/guardrails.js";
import { distanceKm, estimateEta } from "../src/services/eta.js";

describe("food restrictions", () => {
  const combinations = (["veg", "egg", "nonveg"] as const).flatMap(veg_type =>
    [false, true].map(jain_friendly => ({ veg_type, jain_friendly })));
  it.each([
    ["jain", [false, true, false, false, false, false]],
    ["veg", [true, true, false, false, false, false]],
    ["eggetarian", [true, true, true, true, false, false]],
    ["nonveg", [true, true, true, true, true, true]],
  ] as const)("checks every dish type for %s", (diet, allowed) => {
    expect(combinations.map(item => checkDiet(diet, item))).toEqual(allowed);
  });

  it("normalizes both sides and reports all conflicts", () => {
    expect(checkAllergens([" Peanuts ", "tree nuts", "peanut"], ["PEANUT", "tree_nut"]))
      .toEqual({ code: "ALLERGEN_VIOLATION", allergens: ["peanut", "tree_nut"] });
    expect(checkAllergens(["peanut"], ["tree_nut"])).toBeNull();
    expect(checkAllergens(["unknown"], [])?.code).toBe("ALLERGEN_CLARIFICATION_REQUIRED");
  });

  it("blocks closed, incompatible or allergenic dishes", () => {
    const item = { veg_type: "veg" as const, jain_friendly: false, allergens: ["milk"] };
    const profile = { diet: "veg" as const, allergens: [] };
    const open = { is_open: true };
    expect(checkDish(profile, item, open)).toBeNull();
    expect(checkDish(profile, item, { is_open: false })?.code).toBe("RESTAURANT_CLOSED");
    expect(checkDish({ ...profile, diet: "jain" }, item, open)?.code).toBe("DIET_VIOLATION");
    expect(checkDish({ ...profile, allergens: ["dairy"] }, item, open)?.code).toBe("ALLERGEN_VIOLATION");
  });
});

it("uses kilometres, rounds travel up and adds the longest prep once", () => {
  const start = { lat: 0, lng: 0 };
  const end = { lat: 0, lng: 0.01 };
  const items = [{ prep_minutes: 10 }, { prep_minutes: 15 }];
  expect(distanceKm(start, end)).toBeCloseTo(1.112, 3);
  expect(estimateEta(start, end, items)).toBe(24);
  expect(estimateEta(start, start, items)).toBe(20);
  expect(estimateEta(start, end, [])).toBeNull();
});
