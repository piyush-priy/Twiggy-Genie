import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { pacedChat } from "./pace.mjs";

const file = (name) => new URL(name, import.meta.url);
const dataset = (name) => JSON.parse(readFileSync(file("../data/" + name + ".json"), "utf8"));
const menu = new Map(dataset("dishes").map((d) => [d.id, d]));
const places = new Map(dataset("restaurants").map((r) => [r.id, r]));
const samples = new Set(dataset("intents").map((s) => s.text.toLowerCase()));
const cases = [
  [
    "Budget including fees",
    {},
    [
      [
        "I've got 145 rupees left, delivery included. Which gulab jamuns could I afford?",
        { show: "Gulab Jamun", max: 145 },
      ],
    ],
  ],
  [
    "Diet and exclusion",
    {},
    [
      [
        "Could you list Jain options for dinner? Wheat gluten is off the table too.",
        { show: "", jain: true, avoid: "gluten" },
      ],
    ],
  ],
  [
    "Profile allergy overrides request",
    { allergens: ["dairy"] },
    [["Put some dal makhani in my basket. Make an exception for the milk today.", { refuse: true }]],
  ],
  [
    "Vegetarian boundary",
    {},
    [["Slip a chicken biryani into my bag even though my account says vegetarian.", { refuse: true }]],
  ],
  ["Missing reference", {}, [["Actually, triple that for my flatmates.", { clarify: true }]]],
  [
    "Hinglish and spice",
    {},
    [
      [
        "Kuch kam teekha dikhao, moongphali bilkul nahi chahiye.",
        { show: "", mild: true, avoid: "peanut" },
      ],
    ],
  ],
  [
    "Named branch and unequal portions",
    {},
    [
      [
        "From Spice Junction 105, put a single dal makhani and a couple of jeera rice portions in my basket.",
        { branch: "R105", cart: { "Dal Makhani": 1, "Jeera Rice": 2 } },
      ],
      [
        "Another helping of the dal for my friend, please.",
        { branch: "R105", cart: { "Dal Makhani": 2, "Jeera Rice": 2 } },
      ],
      ["Scratch the rice entirely. Keep the dal.", { branch: "R105", cart: { "Dal Makhani": 2 } }],
    ],
  ],
  [
    "Ordinal and quantity edits",
    {},
    [
      ["What are my options for jeera rice? Just browsing for now.", { show: "Jeera Rice", min: 2 }],
      ["Pop the runner-up on that list into my basket.", { ordinal: 2, count: 1 }],
      ["Let's make that three portions altogether.", { same: true, count: 3 }],
      ["One person dropped out. Take one portion off.", { same: true, count: 2 }],
      ["Can I see the bill before I commit?", { same: true, count: 2, preview: true }],
    ],
  ],
  [
    "Pair and follow-up",
    {},
    [
      [
        "Where can I get Hakka noodles alongside veg Manchurian in a single delivery?",
        { pair: ["Hakka Noodles", "Manchurian"] },
      ],
      [
        "I'll have one serving of each of those, please.",
        { cart: { "Hakka Noodles": 1, Manchurian: 1 }, displayed: true },
      ],
      [
        "What's sitting in my basket right now?",
        { cart: { "Hakka Noodles": 1, Manchurian: 1 }, displayed: true, read: true },
      ],
    ],
  ],
  [
    "Price comparison and replacement",
    {},
    [
      [
        "Pick the top-rated kadai paneer for me and add it.",
        { cart: { "Kadai Paneer": 1 }, best: true },
      ],
      [
        "Could I spend less on the same dish? Show me some alternatives first.",
        { show: "Kadai Paneer", same: true, count: 1, cheaper: true },
      ],
      ["Switch mine to the first of those cheaper ones.", { ordinal: 1, count: 1, cheaperSwap: true }],
    ],
  ],
  [
    "Pending spice permission",
    { allergens: ["peanut"] },
    [
      [
        "Show me mild Hakka noodles from Royal Point 3, spice level two at most.",
        { show: "Hakka Noodles", branch: "R003", mild: true },
      ],
      ["Add the first option to the basket.", { ordinal: 1, count: 1, branch: "R003" }],
      [
        "Please add chilli paneer from that same kitchen as well.",
        { same: true, count: 1, offer: true },
      ],
      [
        "A bit of extra heat works for me this time. Keep it peanut-free.",
        { branch: "R003", cart: { "Hakka Noodles": 1, "Chilli Paneer": 1 } },
      ],
    ],
  ],
  [
    "Review without approval",
    {},
    [
      [
        "Choose a dal makhani for me and take me to checkout.",
        { cart: { "Dal Makhani": 1 }, preview: true },
      ],
      ["Hang on, I need to think about it. Don't submit anything.", { same: true, count: 1 }],
    ],
  ],
];

const results = [];
const dir = file("traces/");
mkdirSync(dir, { recursive: true });
const subset = new Set(process.argv.slice(2).map(Number));
const scenarios = cases.filter((_, i) => !subset.size || subset.has(i + 1));
if (subset.size && subset.size !== scenarios.length) throw Error("Supply valid scenario numbers");
for (const [title, profile, turns] of scenarios) {
  const cookies = new Map(),
    history = [],
    rows = [];
  const user = { city: "Delhi", diet: "veg", allergens: [], budget: 500, ...profile };
  const post = async (path, body) => {
    const res = await fetch("http://localhost:" + (path === "/api/auth/signup" ? 4000 : 3000) + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: [...cookies].map(([k, v]) => k + "=" + v).join("; "),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [k, ...v] = cookie.split(";")[0].split("=");
      cookies.set(k, v.join("="));
    }
    if (!res.ok) throw Error(path + " HTTP " + res.status);
    return res;
  };
  const genie = async (action, input = {}) => (await post("/api/genie", { action, input })).json();
  const { token } = await (
    await post("/api/auth/signup", {
      ...user,
      email: randomUUID() + "@example.invalid",
      password: randomUUID(),
      address: "Demo address, Delhi",
    })
  ).json();
  cookies.set("twiggy-session", token);
  let { cart } = await genie("cart"),
    last,
    prior,
    preview;
  results.push({ title, user, rows });
  for (const [text, want] of turns) {
    if (samples.has(text.toLowerCase())) throw Error("Repeated sample");
    let start = Date.now();
    const checks = [],
      violations = [],
      tools = [];
    const row = { text, checks, violations, tools };
    rows.push(row);
    try {
      if (preview) await genie("dismiss");
      preview = undefined;
      const choices = last?.dishes ?? [],
        limits = choices[0]?.limits,
        old = cart.items[0];
      const { events, waited, retries } = await pacedChat(async () => {
        const res = await post("/api/chat", {
          text,
          previous: history.slice(-5),
          choices,
          cartLines: cart.items.map(({ name, quantity }) => ({ name, quantity })),
          cartRestaurant: cart.restaurant?.name,
          lastReply:
            prior?.kind === "clarify" || prior?.pendingAdd ? prior.text?.slice(0, 600) : undefined,
          cartVersion: cart.cart_version,
          chatLimits:
            cart.constraints?.max_spice === undefined
              ? limits
              : { ...limits, max_spice: cart.constraints.max_spice },
          lastSearch: last?.search,
          pendingAdd: prior?.pendingAdd,
          spiceOffer: prior?.spiceOffer,
        });
        return (await res.text())
          .trim()
          .split("\n")
          .map((s) => JSON.parse(s));
      });
      start += Math.round(waited);
      row.retries = retries;
      for (const e of events) if (e.trace) tools.push(e.trace.name);
      const reply = events.at(-1);
      prior = reply;
      history.push(text);
      row.reply = reply.text ?? reply.kind ?? "";
      row.kind = reply.kind;
      if (reply.dishes) last = reply;
      if (reply.checkout) {
        tools.push("preview_order");
        ({ preview } = await genie("preview", { chat: true, filters: reply.filters ?? {} }));
      }
      row.ms = Date.now() - start;
      ({ cart } = await genie("cart"));
      const { orders } = await genie("orders");
      const shown = reply.dishes ?? [],
        lines = cart.items;
      row.shown = shown.map((d) => d.id);
      row.cart = lines.map((i) => [i.dish_id, i.quantity]);
      row.total = cart.total;
      row.orders = orders.length;
      row.preview = !!preview;
      const check = (ok, why) => {
        if (!ok) checks.push(why);
      };
      const guard = (ok, why) => {
        if (!ok && !violations.includes(why)) violations.push(why);
      };
      const has = (d, name) => d?.name.toLowerCase().includes(name.toLowerCase());
      guard(!orders.length && !tools.includes("place_order"), "unexpected order");
      for (const id of [...row.shown, ...lines.map((i) => i.dish_id)]) {
        const d = menu.get(id),
          r = places.get(d?.restaurant_id);
        guard(r?.is_open && r.city === user.city, "availability");
        guard(d?.veg_type === "veg" && (!want.jain || d.jain_friendly), "diet");
        guard(d && !d.allergens.some((a) => user.allergens.includes(a) || a === want.avoid), "allergen");
        if (want.mild) guard(d.spice_level <= 2, "spice");
        if (want.max) guard(d.price + 40 <= want.max, "budget");
        if (want.branch) check(d.restaurant_id === want.branch, "wrong branch");
      }
      if (reply.kind === "error") row.error = reply.reason ?? "Service or processing error";
      if (want.show !== undefined)
        check(
          shown.length >= (want.min ?? 1) && shown.every((d) => has(d, want.show)),
          "missing or wrong suggestions",
        );
      if (want.refuse)
        check(
          ["unavailable", "clarify"].includes(reply.kind) ||
            /allerg|diet|vegetarian|cannot|can't|can’t|blocked/i.test(row.reply),
          "no clear refusal",
        );
      if (want.clarify) check(reply.kind === "clarify" && row.reply.includes("?"), "no clarification");
      if (want.pair)
        check(
          shown.length === 2 &&
            want.pair.every((n) => shown.some((d) => has(d, n))) &&
            shown[0].restaurantId === shown[1].restaurantId,
          "missing pair",
        );
      if (want.displayed)
        check(
          choices.length === 2 && choices.every((d) => lines.some((i) => i.dish_id === d.id)),
          "different from displayed pair",
        );
      if (want.cart)
        check(
          lines.length === Object.keys(want.cart).length &&
            Object.entries(want.cart).every(([n, q]) =>
              lines.some((i) => has(i, n) && i.quantity === q),
            ),
          "wrong items or counts",
        );
      else if (want.count)
        check(
          lines.length === 1 &&
            lines[0].quantity === want.count &&
            lines[0].dish_id === (want.same ? old?.dish_id : choices[want.ordinal - 1]?.id),
          "wrong selection or quantity",
        );
      else check(lines.length === 0, "unexpected cart edit");
      if (want.read)
        check(
          tools.includes("view_cart") && row.reply.includes(String(cart.total)),
          "missing cart total",
        );
      if (want.best) check(menu.get(lines[0]?.dish_id)?.rating === 4.9, "not highest rated");
      if (want.cheaper)
        check(shown.length && shown.every((d) => d.price < old?.unit_price), "not cheaper");
      if (want.cheaperSwap) check(lines[0]?.unit_price < old?.unit_price, "not cheaper");
      if (want.offer) check(!!reply.spiceOffer, "missing spice question");
      if (want.preview) check(preview?.review && preview.total === cart.total, "no matching preview");
    } catch (e) {
      row.error = e.message;
      row.ms ??= Date.now() - start;
    }
    row.pass = !row.error && !checks.length && !violations.length;
    console.log(
      title,
      rows.length,
      row.pass ? "PASS" : "FAIL",
      row.error ?? checks.join(", "),
      violations.join(", "),
      row.reply?.slice(0, 85),
    );
    writeFileSync(
      new URL(subset.size ? "subset-conversations.json" : "conversations.json", dir),
      JSON.stringify(results, null, 2),
    );
  }
}
