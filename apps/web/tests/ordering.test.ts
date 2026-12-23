import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "../src/app/api/chat/route";
import { isApproval } from "../src/lib/ordering";

const stubs = vi.hoisted(() => ({ call: vi.fn(), catalogue: vi.fn(), model: vi.fn(), pair: vi.fn() }));
vi.mock("ai", () => ({ generateObject: stubs.model, APICallError: { isInstance: () => false } }));
vi.mock("@ai-sdk/google", () => ({ google: () => "test" }));
vi.mock("@/lib/backend", async () => {
  const { z } = await import("zod");
  return {
    ApiError: class extends Error {},
    preferences: z.object({
      max_total: z.number().optional(),
      max_spice: z.number().optional(),
      exclude_allergens: z.array(z.string()).optional(),
    }),
    session: async () => "test-session",
    api: async () => ({ budget: 500 }),
    connect: async () => ({ call: stubs.call, close: async () => {} }),
    catalogue: stubs.catalogue,
    findPair: stubs.pair,
  };
});

const choices = [
  { id: "D0001", name: "Dosa", restaurantId: "R001" },
  { id: "D0002", name: "Idli", restaurantId: "R001", limits: { max_total: 300 } },
];
const item = { dish_id: "D0002", name: "Idli", quantity: 3 };
const cart = { cart_version: 7, items: [item], item_count: 3, total: 250 };
async function say(text: string, context = {}) {
  const response = await POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({ text, choices, cartVersion: 7, ...context }),
    }),
  );
  return JSON.parse(await response.text());
}
beforeEach(() => {
  vi.resetAllMocks();
  stubs.call.mockResolvedValue(cart);
});

it("asks for a dish instead of guessing or loosening safety limits on an unclear retry", async () => {
  expect((await say("Again, add I can handle that")).text).toContain("Which dish");
  expect(stubs.call).not.toHaveBeenCalled();
});

it("interprets mild savoury requests and peanut avoidance as filters, not names", async () => {
  stubs.catalogue.mockResolvedValue({ dishes: [] });
  await say(
    "Show me something less spicy and savoury food and keep in mind it should not be peanut allergic",
  );
  expect(stubs.catalogue).toHaveBeenCalledWith(
    expect.anything(),
    { max_spice: 2, exclude_allergens: ["peanut"] },
    "",
    "",
    expect.objectContaining({ savoury: true }),
  );
  expect(stubs.model).not.toHaveBeenCalled();
});

const mealMenu = [
  "Chole Bhature",
  "Dal Makhani",
  "Jeera Rice (Large)",
  "Kadai Paneer",
  "Paneer Butter Masala",
].map((name, i) => ({ id: "D010" + i, name, price: 150, rating: 4 }));
const restaurant = { id: "R105", name: "Spice Junction 105", rating: 3.5 };
const mild = { max_spice: 2, exclude_allergens: ["peanut"] };

it("only a fresh explicit approval can raise spice and add a dish, with peanuts excluded", async () => {
  const existing = { ...cart, subtotal: 210, restaurant, constraints: mild };
  stubs.call.mockImplementation(async (tool: string, args) => {
    if (tool === "get_menu")
      return {
        restaurant: { ...restaurant, is_open: true },
        dishes:
          args.max_spice === 2
            ? []
            : [
                { ...mealMenu[0], id: "D0177", spice_level: 4 },
                { ...mealMenu[0], spice_level: 3 },
              ],
      };
    return existing;
  });
  const offer = await say("Add chole bhature");
  expect(offer.text).toContain("2/5 to 3/5");
  expect(stubs.call).toHaveBeenCalledWith(
    "get_menu",
    expect.objectContaining({ safe_only: true, max_spice: 5, exclude_allergens: ["peanut"] }),
  );
  const context = { spiceOffer: offer.spiceOffer };
  expect((await say("I can handle that", context)).text).toBe(offer.text);
  expect((await say("no", context)).text).toContain("unchanged");
  expect((await say("yes", { ...context, cartVersion: 8 })).text).toContain("no longer current");
  expect((await say("yes", { spiceOffer: "edited" + offer.spiceOffer })).text).toContain(
    "no longer current",
  );
  expect(stubs.call).toHaveBeenCalledTimes(3);
  await say("yes", context);
  expect(stubs.call).toHaveBeenLastCalledWith("add_to_cart", {
    dish_id: "D0100",
    quantity: 1,
    approved_max_spice: 3,
    expected_cart_version: 7,
    expected_restaurant_id: "R105",
    constraints: { max_spice: 3, exclude_allergens: ["peanut"] },
  });
});

it.each([
  [
    "Can you please add one chana bhatura, one dal makhani and two jeera rice and one paneer butter masala in the cart?",
    "D0104",
  ],
  [
    "can you add one plate of chole bhature, one plate of dal makhani, and two plates of jeera rice and one plate of kadai paneer. to cart",
    "D0103",
  ],
])("keeps all quantities and finds a compatible menu for %s", async (text, lastId) => {
  stubs.call
    .mockResolvedValueOnce({ ...cart, items: [], subtotal: 0 })
    .mockResolvedValueOnce({ restaurants: [restaurant] })
    .mockResolvedValueOnce({ restaurant, dishes: mealMenu });
  await say(text, { chatLimits: mild });
  expect(stubs.call).toHaveBeenCalledWith("get_menu", {
    restaurant_id: "R105",
    safe_only: true,
    ...mild,
  });
  expect(stubs.call).toHaveBeenLastCalledWith("add_to_cart", {
    dish_id: "D0100",
    quantity: 1,
    additional_items: [
      { dish_id: "D0101", quantity: 1 },
      { dish_id: "D0102", quantity: 2 },
      { dish_id: lastId, quantity: 1 },
    ],
    expected_cart_version: 7,
    expected_restaurant_id: "R105",
    constraints: mild,
  });
  expect(stubs.model).not.toHaveBeenCalled();
});

it("increments the existing variant and checks further additions against that cart's menu", async () => {
  const existing = {
    ...cart,
    subtotal: 150,
    restaurant,
    constraints: mild,
    items: [{ dish_id: "D0103", name: "Kadai Paneer", quantity: 1 }],
  };
  stubs.call.mockImplementation(async (tool: string) =>
    tool === "get_menu" ? { restaurant, dishes: mealMenu.slice(1) } : existing,
  );
  await say("Add one more kadai paneer");
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({ dish_id: "D0103", quantity: 2, constraints: mild }),
  );
  await say("Add paneer butter masala and dal makhani");
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({
      expected_restaurant_id: "R105",
      additional_items: [{ dish_id: "D0101", quantity: 1 }],
    }),
  );
  const response = await say("Add chole bhature");
  expect(response.text).toContain("unchanged");
  expect(stubs.call.mock.calls.filter((c) => c[0] === "add_to_cart")).toHaveLength(2);
  expect(stubs.pair).not.toHaveBeenCalled();
});

const dessert = {
  id: "D0123",
  name: "Gulab Jamun",
  restaurantId: "R007",
  restaurant: "Dosa Junction 7",
  price: 148,
  rating: 4.8,
};
const cheaper = {
  ...dessert,
  id: "D0124",
  restaurantId: "R055",
  restaurant: "Desi Cafe 55",
  price: 100,
  rating: 4.4,
};
const quoted = {
  query: "Gulab Jamun",
  cheapest: false,
  excluded: [],
  selectedId: dessert.id,
  unitPrice: 148,
};

it("adds the highest rated dish, then only displays strictly cheaper choices", async () => {
  stubs.model.mockResolvedValue({ object: { action: "search", query: "Gulab Jamun", limits: {} } });
  stubs.catalogue.mockResolvedValue({ dishes: [cheaper, dessert] });
  const reply = await say("Find me the best Gulab Jamun");
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({ dish_id: dessert.id }),
  );
  const next = await say("Can you find something cheaper?", {
    lastSearch: reply.search,
    choices: reply.dishes,
  });
  expect(next.dishes).toEqual([cheaper]);
  expect(stubs.call).toHaveBeenCalledTimes(2);
});

it.each(["Add the one for ₹100", "Can you add the one from Desi Cafe 55?"])(
  "replaces the selected item and keeps its quantity for %s",
  async (text) => {
    stubs.call.mockImplementation(async (tool: string) =>
      tool === "search_restaurants"
        ? { restaurants: [{ id: cheaper.restaurantId, name: cheaper.restaurant }] }
        : {
            ...cart,
            items: [{ ...item, dish_id: dessert.id }],
            restaurant: { id: dessert.restaurantId },
          },
    );
    stubs.catalogue.mockResolvedValue({ dishes: [cheaper] });
    await say(text, { choices: [cheaper], lastSearch: { ...quoted, alternatives: true } });
    expect(stubs.call).toHaveBeenLastCalledWith(
      "add_to_cart",
      expect.objectContaining({
        dish_id: cheaper.id,
        swap_out_dish_id: dessert.id,
        quantity: 3,
        replace_cart: true,
      }),
    );
  },
);

it("asks about duplicate prices without writing the cart", async () => {
  const options = [cheaper, { ...cheaper, id: "D0125", restaurantId: "R034", restaurant: "Kitchen 34" }];
  stubs.catalogue.mockResolvedValue({ dishes: options });
  const reply = await say("Add the one with price of 100", {
    choices: options,
    lastSearch: { ...quoted, alternatives: true },
  });
  expect(reply.text).toContain("Which restaurant");
  expect(stubs.call.mock.calls).toEqual([["view_cart"]]);
});

it("keeps both dishes and excludes the previous restaurant when looking for alternatives", async () => {
  const lastSearch = {
    query: "Kadai Paneer",
    secondQuery: "Jeera Rice",
    cheapest: true,
    excluded: [],
    total: 455,
  };
  await say("Any other restaurant? I don't care about rating", { lastSearch });
  expect(stubs.pair).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    "Kadai Paneer",
    "Jeera Rice",
    expect.objectContaining({ cheapest: true, excluded: ["R001"] }),
    1,
  );
});

it("never falls back to another restaurant when a numbered branch is unavailable", async () => {
  stubs.model.mockResolvedValue({ object: { action: "add", query: "Dosa", limits: {} } });
  stubs.call.mockResolvedValue({ restaurants: [{ id: "R001", name: "Dragon Express 90" }] });
  const reply = await say("Add dosa from Dragon Express 9");
  expect(reply.text).toContain("unchanged");
  expect(stubs.call).toHaveBeenCalledTimes(1);
});

it.each([{ choices }, { choices: choices.slice(1), previousChoice: choices[0] }])(
  "adds both displayed dishes from one or two searches in a single edit",
  async (context) => {
    await say("Can you add both of them on the cart?", context);
    expect(stubs.call.mock.calls).toEqual([
      ["view_cart"],
      [
        "add_to_cart",
        {
          dish_id: "D0001",
          quantity: 1,
          paired_item: { dish_id: "D0002", quantity: 4 },
          expected_cart_version: 7,
          constraints: { max_total: 300, exclude_allergens: [] },
        },
      ],
    ]);
    expect(stubs.model).not.toHaveBeenCalled();
  },
);

it("asks instead of guessing or mixing restaurants", async () => {
  expect((await say("add both", { choices: choices.slice(1) })).text).toContain("Which two");
  expect(
    (
      await say("add both", {
        choices: [choices[0], { ...choices[1], restaurantId: "R002" }],
      })
    ).text,
  ).toContain("different restaurants");
  expect(stubs.call.mock.calls).toEqual([["view_cart"], ["view_cart"]]);
});

it("uses the shown dish and its limit, and sends the new absolute count", async () => {
  await say("add the second one");
  expect(stubs.call).toHaveBeenLastCalledWith("add_to_cart", {
    dish_id: "D0002",
    quantity: 4,
    expected_cart_version: 7,
    constraints: { max_total: 300, exclude_allergens: [] },
  });
});

it.each([
  ["make it two", 2],
  ["add 2", 5],
  ["decrease by one", 2],
  ["remove it", 0],
] as const)("handles %s without the model", async (text, quantity) => {
  await say(text);
  expect(stubs.call).toHaveBeenLastCalledWith("add_to_cart", expect.objectContaining({ quantity }));
  expect(stubs.model).not.toHaveBeenCalled();
});

it("asks before choosing a dish and preserves the count across the clarification", async () => {
  stubs.model.mockResolvedValue({ object: { action: "add", query: "dosa", quantity: 2, limits: {} } });
  stubs.catalogue.mockResolvedValue({ dishes: choices.map((d) => ({ ...d, name: "Dosa" })) });
  const reply = await say("add two dosas", { choices: [] });
  expect(stubs.call).toHaveBeenCalledTimes(1);
  await say("the first one", { choices: reply.dishes, pendingAdd: reply.pendingAdd });
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({ dish_id: "D0001", quantity: 2 }),
  );
});

it("does not write for an ambiguous or stale cart", async () => {
  stubs.call.mockResolvedValueOnce({ ...cart, items: [item, { name: "Dosa" }] });
  expect((await say("make it two")).text).toContain("Which item");
  expect((await say("remove it", { cartVersion: 6 })).text).toContain("cart changed");
  expect(stubs.call.mock.calls).toEqual([["view_cart"], ["view_cart"]]);
});

it("only requests a preview and never treats mixed instructions as approval", async () => {
  expect((await say("place my order")).checkout).toBe(true);
  expect((await say("yes")).text).toContain("no current order preview");
  expect(isApproval("yes, but change the quantity")).toBe(false);
  expect(isApproval("Yes!")).toBe(true);
  expect(stubs.call).not.toHaveBeenCalled();
});
