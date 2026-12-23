import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "../src/app/api/chat/route";
import { isApproval } from "../src/lib/ordering";

const stubs = vi.hoisted(() => ({ call: vi.fn(), catalogue: vi.fn(), model: vi.fn(), pair: vi.fn() }));
vi.mock("ai", () => ({
  generateObject: stubs.model,
  APICallError: {
    isInstance: (error: { statusCode?: number }) => typeof error?.statusCode === "number",
  },
}));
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
const cart = { cart_version: 7, items: [item], item_count: 3, subtotal: 210, total: 250 };
async function say(text: string, context = {}) {
  const response = await POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({ text, choices, cartVersion: 7, ...context }),
    }),
  );
  return JSON.parse(await response.text());
}
// Test the executor against typed decisions, independently of live model accuracy.
function decision(fields: Record<string, unknown>) {
  stubs.model.mockResolvedValueOnce({
    object: { action: "add", query: "", question: "", cuisine: "", limits: {}, ...fields },
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  stubs.call.mockResolvedValue(cart);
});

it("reports a rate limit without making a second call or changing the cart", async () => {
  stubs.model.mockRejectedValueOnce(Object.assign(new Error("quota"), { statusCode: 429 }));
  const reply = await say("Add some lunch");
  expect(reply.reason).toBe("rate_limit");
  expect(stubs.model).toHaveBeenCalledOnce();
  expect(stubs.call).not.toHaveBeenCalled();
});

it("waits before retrying a provider outage and performs the resulting edit only once", async () => {
  vi.useFakeTimers();
  try {
    stubs.model.mockRejectedValueOnce(Object.assign(new Error("unavailable"), { statusCode: 503 }));
    decision({ position: 1 });
    const response = say("I'll take the first one");
    await vi.advanceTimersByTimeAsync(12999);
    expect(stubs.model).toHaveBeenCalledOnce();
    expect(stubs.call).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await response;
    expect(stubs.model).toHaveBeenCalledTimes(2);
    expect(stubs.call.mock.calls.map(([name]) => name)).toEqual(["view_cart", "add_to_cart"]);
  } finally {
    vi.useRealTimers();
  }
});

it("asks for a dish instead of guessing or loosening safety limits on an unclear retry", async () => {
  decision({ action: "clarify", question: "Which dish should I check?" });
  expect((await say("Again, add I can handle that")).text).toContain("Which dish");
  expect(stubs.call).not.toHaveBeenCalled();
});

it("interprets mild savoury requests and peanut avoidance as filters, not names", async () => {
  decision({ action: "search", savoury: true, limits: { max_spice: 2 } });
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
  expect(stubs.model).toHaveBeenCalledOnce();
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

it("keeps individual counts on a named branch even if the model also proposes a position", async () => {
  stubs.call
    .mockResolvedValueOnce({ restaurants: [restaurant] })
    .mockResolvedValueOnce({ ...cart, items: [], subtotal: 0 })
    .mockResolvedValueOnce({ restaurant, dishes: mealMenu });
  decision({
    position: 1,
    restaurant: restaurant.name,
    items: [
      { query: "dal makhani", quantity: 1 },
      { query: "jeera rice", quantity: 2 },
    ],
  });
  await say("Spice Junction 105 for the dal and a double portion of rice", { choices: [] });
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({
      dish_id: "D0101",
      quantity: 1,
      additional_items: [{ dish_id: "D0102", quantity: 2 }],
      expected_restaurant_id: restaurant.id,
    }),
  );
});

it("retains a matching dish at each branch and uses the displayed index without a pending question", async () => {
  const rice = { ...mealMenu[2], restaurant: restaurant.name, restaurantId: restaurant.id };
  const other = { ...rice, id: "D0234", restaurant: "Cafe 3", restaurantId: "R003" };
  stubs.catalogue.mockResolvedValue({ dishes: [rice, { ...rice, id: "D0201" }, other] });
  decision({ action: "search", query: "jeera rice" });
  const found = await say("Which places have jeera rice?", { choices: [] });
  expect(found.dishes).toEqual([rice, other]);
  decision({ position: 2, restaurant: other.restaurant });
  await say("I'll go with number two", { choices: found.dishes });
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({ dish_id: other.id, quantity: 1 }),
  );
});

it("checks a contextual branch against the live cart before changing it", async () => {
  stubs.call.mockResolvedValue({ ...cart, restaurant });
  decision({ restaurant: "Cafe 3", query: "jeera rice" });
  const reply = await say("Also some rice from that kitchen", { cartRestaurant: "Cafe 3" });
  expect(reply.kind).toBe("clarify");
  expect(stubs.call.mock.calls).toEqual([["view_cart"]]);
});

it("chooses a dish and requests a review in the same turn without placing an order", async () => {
  const dish = { ...mealMenu[1], restaurant: restaurant.name, restaurantId: restaurant.id };
  stubs.catalogue.mockResolvedValue({ dishes: [dish] });
  decision({ action: "checkout", pick: true, query: "dal makhani" });
  const reply = await say("Select dal makhani and bring up the bill", { choices: [] });
  expect(reply.checkout).toBe(true);
  expect(stubs.call.mock.calls.map(([tool]) => tool)).toEqual(["view_cart", "add_to_cart"]);
});

it.each(["yes", "I can handle that", "A little more spice is fine with me", "voice"])(
  "accepts %s only for a current spice offer and keeps peanuts excluded",
  async (reply) => {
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
    decision({ query: "chole bhature" });
    const offer = await say("Add chole bhature");
    expect(offer.text).toContain("2/5 to 3/5");
    expect(stubs.call).toHaveBeenCalledWith(
      "get_menu",
      expect.objectContaining({ safe_only: true, max_spice: 5, exclude_allergens: ["peanut"] }),
    );
    const context = { spiceOffer: offer.spiceOffer };
    expect((await say("I can handle that", { ...context, cartVersion: 8 })).text).toContain(
      "no longer current",
    );
    expect((await say("no", context)).text).toContain("unchanged");
    expect((await say("yes", { ...context, cartVersion: 8 })).text).toContain("no longer current");
    expect((await say("yes", { spiceOffer: "edited" + offer.spiceOffer })).text).toContain(
      "no longer current",
    );
    expect(stubs.call).toHaveBeenCalledTimes(3);
    if (reply === "voice") {
      stubs.model.mockResolvedValueOnce({ object: { transcript: "I can handle that." } });
      stubs.model.mockResolvedValueOnce({ object: { conditional: false, decision: "accept" } });
      const form = new FormData();
      form.append("context", JSON.stringify({ ...context, cartVersion: 7 }));
      form.append("audio", new Blob(["speech"], { type: "audio/webm" }), "speech");
      const response = await POST(
        new Request("http://localhost/api/chat", {
          method: "POST",
          headers: { "Content-Length": "500" },
          body: form,
        }),
      );
      expect(await response.text()).toContain("Spice limit raised");
    } else {
      stubs.model.mockResolvedValueOnce({ object: { conditional: false, decision: "accept" } });
      expect((await say(reply, context)).text).toContain("Spice limit raised");
    }
    if (reply === "yes") expect(stubs.model).toHaveBeenCalledTimes(1);
    else
      expect(JSON.parse(stubs.model.mock.calls.at(-1)![0].prompt)).toEqual({
        previousLevel: 2,
        proposedLevel: 3,
        enforced: ["peanut"],
        reply: reply === "voice" ? "I can handle that." : reply,
      });
    expect(stubs.call).toHaveBeenCalledTimes(4);
    expect(stubs.call).toHaveBeenLastCalledWith("add_to_cart", {
      dish_id: "D0100",
      quantity: 1,
      approved_max_spice: 3,
      expected_cart_version: 7,
      expected_restaurant_id: "R105",
      constraints: { max_spice: 3, exclude_allergens: ["peanut"] },
    });
  },
);

it("keeps uncertain and failed interpretations pending and never treats a refusal as consent", async () => {
  const existing = { ...cart, subtotal: 210, restaurant, constraints: mild };
  stubs.call.mockImplementation(async (tool: string, args) =>
    tool === "get_menu"
      ? {
          restaurant: { ...restaurant, is_open: true },
          dishes: args.max_spice === 2 ? [] : [{ ...mealMenu[0], spice_level: 3 }],
        }
      : existing,
  );
  decision({ query: "chole bhature" });
  const { spiceOffer } = await say("Add chole bhature");
  stubs.model
    .mockResolvedValueOnce({ object: { conditional: false, decision: "clarify" } })
    .mockResolvedValueOnce({ object: { conditional: true, decision: "accept" } })
    .mockRejectedValueOnce(new Error("model unavailable"))
    .mockResolvedValueOnce({ object: { conditional: false, decision: "decline" } });
  expect((await say("I might be okay with it", { spiceOffer })).spiceOffer).toBe(spiceOffer);
  expect((await say("Only if you guarantee no more than two", { spiceOffer })).spiceOffer).toBe(
    spiceOffer,
  );
  expect((await say("That level works for me", { spiceOffer })).spiceOffer).toBe(spiceOffer);
  const refusal = await say("I'd rather keep it as it was", { spiceOffer });
  expect(refusal.text).toContain("unchanged");
  expect(refusal.spiceOffer).toBeUndefined();
  expect(stubs.call.mock.calls.map(([name]) => name)).toEqual(["view_cart", "get_menu", "get_menu"]);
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
  decision({
    items: [
      { query: "chana bhatura", quantity: 1 },
      { query: "dal makhani", quantity: 1 },
      { query: "jeera rice", quantity: 2 },
      { query: lastId === "D0104" ? "paneer butter masala" : "kadai paneer", quantity: 1 },
    ],
  });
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
  expect(stubs.model).toHaveBeenCalledOnce();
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
  decision({ query: "kadai paneer", quantity: 1 });
  decision({ query: "paneer butter masala", secondQuery: "dal makhani" });
  decision({ query: "chole bhature" });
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
  decision({ best: true, query: "Gulab Jamun" });
  decision({ action: "search", cheaper: true });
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
    decision(text.includes("₹") ? { choicePrice: 100 } : { restaurant: "Desi Cafe 55" });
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

it.each([100, 165])(
  "resolves a swap by displayed index and rechecks the live price of %i",
  async (price) => {
    stubs.call.mockResolvedValue({
      ...cart,
      items: [{ ...item, dish_id: dessert.id, unit_price: 148 }],
      restaurant: { id: dessert.restaurantId },
    });
    stubs.catalogue.mockResolvedValue({ dishes: [{ ...cheaper, price }, dessert] });
    decision({ action: "swap", position: 1, query: "gulab jamun" });
    await say("Switch mine to the first of those", {
      choices: [cheaper],
      lastSearch: { ...quoted, alternatives: true },
    });
    if (price === 100)
      expect(stubs.call).toHaveBeenLastCalledWith(
        "add_to_cart",
        expect.objectContaining({
          dish_id: cheaper.id,
          swap_out_dish_id: dessert.id,
          quantity: 3,
        }),
      );
    else expect(stubs.call.mock.calls).toEqual([["view_cart"]]);
  },
);

it("asks about duplicate prices without writing the cart", async () => {
  const options = [cheaper, { ...cheaper, id: "D0125", restaurantId: "R034", restaurant: "Kitchen 34" }];
  stubs.catalogue.mockResolvedValue({ dishes: options });
  decision({ choicePrice: 100 });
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
  decision({ action: "search", another: true, cheapest: true });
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
  stubs.model.mockResolvedValue({
    object: { action: "add", query: "Dosa", restaurant: "Dragon Express 9", limits: {} },
  });
  stubs.call.mockResolvedValue({ restaurants: [{ id: "R001", name: "Dragon Express 90" }] });
  const reply = await say("Add dosa from Dragon Express 9");
  expect(reply.text).toContain("unchanged");
  expect(stubs.call).toHaveBeenCalledTimes(1);
});

it.each([{ choices }, { choices: choices.slice(1), previousChoice: choices[0] }])(
  "adds both displayed dishes from one or two searches in a single edit",
  async (context) => {
    decision({ both: true });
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
    expect(stubs.model).toHaveBeenCalledOnce();
  },
);

it("asks instead of guessing or mixing restaurants", async () => {
  decision({ both: true });
  decision({ both: true });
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
  decision({ position: 2 });
  await say("add the second one");
  expect(stubs.call).toHaveBeenLastCalledWith("add_to_cart", {
    dish_id: "D0002",
    quantity: 4,
    expected_cart_version: 7,
    constraints: { max_total: 300, exclude_allergens: [] },
  });
});

it.each([
  ["make it two", 2, "set", 2],
  ["add 2", 5, "increase", 2],
  ["decrease by one", 2, "decrease", 1],
  ["remove it", 0, "remove", undefined],
] as const)("executes the interpreted edit for %s", async (text, quantity, action, count) => {
  decision({ action, quantity: count });
  await say(text);
  expect(stubs.call).toHaveBeenLastCalledWith("add_to_cart", expect.objectContaining({ quantity }));
  expect(stubs.model).toHaveBeenCalledOnce();
});

it("asks before choosing a dish and preserves the count across the clarification", async () => {
  stubs.model.mockResolvedValue({ object: { action: "add", query: "dosa", quantity: 2, limits: {} } });
  stubs.catalogue.mockResolvedValue({ dishes: choices.map((d) => ({ ...d, name: "Dosa" })) });
  const reply = await say("add two dosas", { choices: [] });
  expect(stubs.call).toHaveBeenCalledTimes(1);
  decision({ position: 1 });
  await say("the first one", { choices: reply.dishes, pendingAdd: reply.pendingAdd });
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({ dish_id: "D0001", quantity: 2 }),
  );
});

it("allows a pending ordinal to echo only its own restaurant", async () => {
  const context = {
    choices: choices.map((d) => ({ ...d, restaurant: "Cafe 1" })),
    pendingAdd: { quantity: 2, checkout: false },
  };
  decision({ position: 1, restaurant: "Cafe 2" });
  expect((await say("the first one", context)).kind).toBe("clarify");
  expect(stubs.call).not.toHaveBeenCalled();
  decision({ position: 1, restaurant: "Cafe 1" });
  await say("the first one", context);
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({ dish_id: "D0001", quantity: 2 }),
  );
});

it("does not write for an ambiguous or stale cart", async () => {
  stubs.call.mockResolvedValueOnce({ ...cart, items: [item, { name: "Dosa" }] });
  decision({ action: "set", quantity: 2 });
  decision({ action: "remove" });
  expect((await say("make it two")).text).toContain("Which item");
  expect((await say("remove it", { cartVersion: 6 })).text).toContain("cart changed");
  expect(stubs.call.mock.calls).toEqual([["view_cart"], ["view_cart"]]);
});

it("only requests a preview and never treats mixed instructions as approval", async () => {
  decision({ action: "checkout" });
  expect((await say("place my order")).checkout).toBe(true);
  expect((await say("yes")).text).toContain("no current order preview");
  expect(isApproval("yes, but change the quantity")).toBe(false);
  expect(isApproval("I can handle that")).toBe(false);
  expect(isApproval("Yes!")).toBe(true);
  expect(stubs.call).not.toHaveBeenCalled();
});

it("passes displayed options and cart lines to the interpreter without session or checkout data", async () => {
  decision({ action: "clarify", question: "Which item do you mean?" });
  const cartLines = [{ name: "Jeera Rice", quantity: 2 }];
  const text = "Would you mind changing that one?";
  await say(text, { cartLines, previous: ["I need dinner"], review: "private", token: "secret" });
  const prompt = JSON.parse(stubs.model.mock.calls[0]![0].prompt);
  expect(prompt).toEqual({
    previous: ["I need dinner"],
    choices: [{ name: "Dosa" }, { name: "Idli" }],
    cart: cartLines,
    text,
  });
  expect(stubs.call).not.toHaveBeenCalled();
});

it("executes a semantic swap in one edit and keeps the old quantity", async () => {
  decision({ action: "swap", replaceQuery: "Idli", query: "Dosa" });
  const replacement = { ...choices[0], price: 100, spice_level: 1 };
  stubs.call
    .mockResolvedValueOnce({ ...cart, restaurant: { id: "R001" } })
    .mockResolvedValueOnce({ dishes: [replacement] });
  stubs.catalogue.mockResolvedValue({ dishes: [replacement] });
  await say("Could you trade my idlis for dosas?");
  expect(stubs.call).toHaveBeenLastCalledWith(
    "add_to_cart",
    expect.objectContaining({
      dish_id: "D0001",
      quantity: 3,
      swap_out_dish_id: item.dish_id,
      expected_cart_version: 7,
      expected_restaurant_id: "R001",
    }),
  );
});

it("uses structured button filters independently of their display labels", async () => {
  stubs.catalogue.mockResolvedValue({ dishes: [] });
  await say("Budget picks", { preset: { limits: { max_total: 225 } } });
  expect(stubs.catalogue).toHaveBeenCalledWith(
    expect.anything(),
    { max_total: 225 },
    "",
    "",
    expect.anything(),
  );
  expect(stubs.model).not.toHaveBeenCalled();
});
