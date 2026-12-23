import { APICallError } from "ai";
import { interpret } from "../../../lib/intent";
import { issueOffer, readOffer } from "../../../lib/spiceOffer";
import { classifySpiceReply } from "../../../lib/spiceDecision";

import { z } from "zod";
import { api, ApiError, catalogue, connect, findPair, preferences, session } from "@/lib/backend";
import type { Cart, Dish, Limits, Profile, RestaurantMatch, SearchContext } from "@/lib/menu";
import { addMeal, avoidPeanut, dishName } from "../../../lib/meal";
import { cheaperOptions, requestedPlace, resolvePlace } from "../../../lib/search";
import {
  bill,
  isApproval,
  nextQuantity,
  resolveLine,
  type Choice,
  type Command,
} from "../../../lib/ordering";

function applyLimits(filters: Limits, selections: { limits?: Limits }[]) {
  for (const selected of selections) {
    const prior = selected.limits;
    if (!prior) continue;
    for (const k of ["max_total", "max_eta", "max_spice"] as const) {
      if (prior[k] !== undefined) filters[k] = Math.min(prior[k], filters[k] ?? Infinity);
    }
    if (prior.min_spice !== undefined)
      filters.min_spice = Math.max(prior.min_spice, filters.min_spice ?? 0);
    filters.exclude_allergens = [
      ...new Set([...(filters.exclude_allergens ?? []), ...(prior.exclude_allergens ?? [])]),
    ];
    const diets = ["nonveg", "eggetarian", "veg", "jain"];
    if (prior.diet && diets.indexOf(prior.diet) > diets.indexOf(filters.diet ?? "nonveg"))
      filters.diet = prior.diet;
  }
}
const choiceSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurantId: z.string().regex(/^R\d{3}$/),
  name: z.string().max(200),
  restaurant: z.string().max(200).optional(),
  price: z.number().nonnegative().optional(),
  limits: preferences.optional(),
});
const context = z.object({
  cartRestaurant: z.string().max(200).optional(),
  lastReply: z.string().max(600).optional(),
  cartLines: z
    .array(z.object({ name: z.string().max(200), quantity: z.number().int().positive() }))
    .max(25)
    .default([]),
  preset: z
    .object({ cuisine: z.string().max(60).optional(), limits: preferences.optional() })
    .optional(),
  spiceOffer: z.string().max(8000).optional(),
  chatLimits: preferences.optional(),
  lastSearch: z
    .object({
      query: z.string().max(200),
      secondQuery: z.string().max(100).optional(),
      cheapest: z.boolean(),
      excluded: z.array(z.string().regex(/^R\d{3}$/)).max(25),
      total: z.number().nonnegative().optional(),
      unitPrice: z.number().nonnegative().optional(),
      selectedId: z
        .string()
        .regex(/^D\d{4}$/)
        .optional(),
      alternatives: z.boolean().optional(),
    })
    .optional(),
  pendingAdd: z
    .object({ quantity: z.number().int().positive().max(999), checkout: z.boolean() })
    .optional(),
  choices: z.array(choiceSchema).max(6).default([]),
  previousChoice: choiceSchema.optional(),
  cartVersion: z.number().int().nonnegative().optional(),
  previous: z.array(z.string().max(500)).max(5).default([]),
  limits: preferences.default({}),
});
const textRequest = context.extend({ text: z.string().trim().min(1).max(500) });
const audioTypes = new Set(["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"]);
const maxUpload = 1_000_000;

async function readRequest(req: Request) {
  if (req.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const length = Number(req.headers.get("content-length"));
    if (!length || length > maxUpload) return;
    const form = await req.formData();
    const audio = form.get("audio");
    const metadata = form.get("context");
    if (
      !(audio instanceof File) ||
      !audio.size ||
      audio.size > maxUpload ||
      !audioTypes.has(audio.type) ||
      typeof metadata !== "string"
    )
      return;
    return { ...context.parse(JSON.parse(metadata)), text: "", audio };
  }
  return { ...textRequest.parse(await req.json()), audio: undefined };
}
export async function POST(req: Request) {
  if (
    req.headers.get("origin") &&
    new URL(req.headers.get("origin")!).host !== req.headers.get("host")
  ) {
    return new Response(null, { status: 403 });
  }
  const body = await readRequest(req).catch(() => undefined);
  if (!body) return new Response(null, { status: 400 });
  const { text, previous, limits, audio, choices, cartVersion } = body;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: object) =>
        controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
      let tools: Awaited<ReturnType<typeof connect>> | undefined;
      try {
        const token = await session();
        const profile = await api<Profile>("me", token);
        const interpretMessage = () =>
          interpret(
            text,
            {
              previous,
              choices: choices.map(({ name, price, restaurant }) => ({ name, price, restaurant })),
              cart: body.cartLines,
              cartRestaurant: body.cartRestaurant,
              lastReply: body.lastReply,
              lastSearch: body.lastSearch,
              pendingAdd: body.pendingAdd,
            },
            audio,
            (usage) => send({ usage }),
          );
        const voiceResult = audio ? await interpretMessage() : undefined;
        if (audio) {
          const transcript = voiceResult?.transcript?.trim();
          if (!transcript || transcript.length > 500) {
            send({ text: "I couldn’t make out the full request. Please try again or type it here." });
            return;
          }
          send({ transcript });
        }
        const utterance = voiceResult?.transcript?.trim() || text;
        if (body.spiceOffer) {
          const offer = readOffer(token, body.spiceOffer);
          if (
            !offer ||
            offer.edit.expected_cart_version !== cartVersion ||
            offer.previousLevel === undefined
          ) {
            send({ text: "That spice offer is no longer current. Ask me to add the dish again." });
            return;
          }
          // Unambiguous short answers work offline. Other replies are interpreted in the offer's context.
          const decision = /^yes[.!]*$/i.test(utterance)
            ? "accept"
            : /^no[.!]*$/i.test(utterance)
              ? "decline"
              : await classifySpiceReply(utterance, offer.previousLevel, offer.edit.approved_max_spice, [
                  ...new Set([
                    ...(profile.allergens ?? []),
                    ...(offer.edit.constraints.exclude_allergens ?? []),
                  ]),
                ]);
          if (decision === "decline") {
            send({ text: "I kept your spice limit and cart unchanged." });
            return;
          }
          if (decision === "clarify" || decision === "unavailable") {
            send({ text: "I haven’t changed your cart. " + offer.prompt, spiceOffer: body.spiceOffer });
            return;
          }
          if (decision === "accept") {
            if (offer.expires <= Date.now()) {
              send({ text: "That spice offer expired. Ask me to add the dish again." });
              return;
            }
            tools = await connect(token, (trace) => send({ trace }));
            const cart = await tools.call<Cart>("add_to_cart", offer.edit);
            send({
              cart,
              text:
                "Spice limit raised to " +
                offer.edit.approved_max_spice +
                "/5 for this order only. Allergy restrictions are unchanged.\n" +
                bill(cart) +
                (cart.exceeds_budget
                  ? "\nThis exceeds your usual ₹" + profile.budget + " budget."
                  : "") +
                "\nSay “review my order” to check out.",
            });
            return;
          }
        }
        if (isApproval(utterance)) {
          send({ text: "There’s no current order preview. Say “review my order” first." });
          return;
        }
        const last = body.lastSearch;
        const result: Command =
          voiceResult ??
          (body.preset
            ? {
                action: "search",
                cuisine: body.preset.cuisine ?? "",
                limits: body.preset.limits ?? {},
                query: "",
                question: "",
              }
            : await interpretMessage());
        const savoury = !!result.savoury;
        // A replacement chosen from a comparison is a selection from those
        // offers. Do not run the generic same-restaurant substitution search.
        if (
          last?.alternatives &&
          last.selectedId &&
          result.action === "swap" &&
          (result.position ||
            result.choicePrice !== undefined ||
            result.restaurant ||
            result.cheaper ||
            !result.query ||
            dishName(result.query) === dishName(last.query))
        ) {
          result.action = "add";
          result.query = last.query;
          result.pick = result.best = result.both = false;
          result.items = undefined;
          result.secondQuery = undefined;
        }
        const selectAlternative =
          last?.alternatives &&
          result.action === "add" &&
          (result.choicePrice !== undefined || !!result.restaurant || !!result.position);
        if (result.action === "search" && (result.pick || result.checkout)) result.action = "add";
        if (result.action === "clarify" || result.question) {
          send({ kind: "clarify", text: result.question || "Which dish or cuisine would you like?" });
          return;
        }
        if (result.query && dishName(result.query) !== result.query.toLowerCase())
          result.query = dishName(result.query);
        if (result.secondQuery && dishName(result.secondQuery) !== result.secondQuery.toLowerCase())
          result.secondQuery = dishName(result.secondQuery);
        if (result.action === "checkout" && (result.pick || result.items?.length)) {
          result.action = "add";
          result.checkout = true;
        }
        // An index identifies a displayed item, never the number of servings.
        if (result.action === "add" && (result.items?.length || result.query) && !choices.length)
          result.position = undefined;
        if (
          result.action === "add" &&
          result.query &&
          result.secondQuery &&
          !last?.secondQuery &&
          !body.previousChoice
        )
          result.both = false;
        if (
          result.both &&
          (result.items?.length || result.secondQuery) &&
          choices.length !== 2 &&
          !(choices.length === 1 && body.previousChoice)
        )
          result.both = false;
        const named = requestedPlace(utterance, result.restaurant);
        const index =
          result.action === "add" && result.position ? choices[result.position - 1] : undefined;
        const implicitBranch =
          result.action === "add" ? (index?.restaurant ?? body.cartRestaurant) : undefined;
        const echoedBranch =
          implicitBranch &&
          implicitBranch.trim().toLowerCase() === result.restaurant?.trim().toLowerCase();
        if (
          result.restaurant &&
          !named &&
          !echoedBranch &&
          (result.action === "add" || result.action === "search")
        ) {
          send({ kind: "clarify", text: "Which restaurant and branch should I use?" });
          return;
        }
        if (result.action === "add" && result.items && result.items.length >= 2) {
          result.query = result.items[0]!.query;
          result.secondQuery = result.items[1]!.query;
          result.position = undefined;
          if (result.items.length > 2 || result.items.some((i) => i.quantity !== 1)) result.both = false;
        }
        const best = !!result.best && result.action === "add" && !!result.query && !result.secondQuery;
        const cheaper = last?.unitPrice && result.action === "search" && result.cheaper;
        const repeat = last && (result.another || result.cheaper) && result.action === "search";
        if (repeat) {
          result.query = last.query;
          result.secondQuery = last.secondQuery;
          result.cuisine = "";
          result.question = "";
        }
        const filters: Limits = { ...result.limits };
        if (body.chatLimits) applyLimits(filters, [{ limits: body.chatLimits }]);
        if ([...previous, utterance].some(avoidPeanut))
          filters.exclude_allergens = [...new Set([...(filters.exclude_allergens ?? []), "peanut"])];
        if (repeat || cheaper) applyLimits(filters, choices);
        applyLimits(filters, [{ limits }]);
        if (!filters.exclude_allergens?.length) delete filters.exclude_allergens;
        if (result.action === "checkout") {
          send({ checkout: true, filters });
          return;
        }
        tools = await connect(token, (trace) => send({ trace }));
        const terms = [result.query, result.secondQuery].filter((q): q is string => !!q);
        const sameMeal =
          last &&
          (result.both ||
            (terms.length > 0 &&
              terms.every((q) =>
                [last.query, last.secondQuery].some((t) => t?.toLowerCase() === q.toLowerCase()),
              )));
        const addingPrevious = result.action === "add" && sameMeal;
        if (addingPrevious) applyLimits(filters, choices);
        const cheapest =
          !!result.cheapest || !!result.cheaper || !!((repeat || addingPrevious) && last?.cheapest);
        const excluded =
          repeat && !named && (result.another || !!last.secondQuery)
            ? [...new Set([...last.excluded, ...choices.map((d) => d.restaurantId)])]
            : [];
        let restaurantId: string | undefined;
        if (named && (result.action === "add" || result.action === "search")) {
          const { restaurants } = await tools.call<{ restaurants: RestaurantMatch[] }>(
            "search_restaurants",
            { limit: 25 },
          );
          const places = resolvePlace(restaurants, named);
          if (places.length !== 1) {
            send({
              kind: places.length ? "clarify" : "unavailable",
              text: places.length
                ? "Which branch do you mean? " + places.map((p) => p.name).join(", ")
                : "I couldn’t find an open restaurant matching “" +
                  named +
                  "” in your city. Your cart is unchanged.",
            });
            return;
          }
          restaurantId = places[0]!.id;
          if (result.both && last?.secondQuery && choices.some((d) => d.restaurantId !== restaurantId)) {
            result.query = last.query;
            result.secondQuery = last.secondQuery;
            result.both = false;
          }
        }
        // Keep the quoted variants when the user names the same pair again.
        if (
          addingPrevious &&
          (!result.items?.length ||
            (result.items.length === 2 && result.items.every((i) => i.quantity === 1))) &&
          result.secondQuery &&
          last?.secondQuery &&
          choices.length === 2 &&
          choices.every((d) => !restaurantId || d.restaurantId === restaurantId) &&
          !body.pendingAdd &&
          (!cheapest || last.cheapest)
        )
          result.both = true;
        const selectionRules = { cheapest, excluded, restaurantId };
        const search: SearchContext = {
          query: result.query,
          secondQuery: result.secondQuery,
          cheapest,
          excluded,
        };
        if (cheaper && last?.unitPrice) {
          const { dishes } = await catalogue(tools, filters, last.query, "", selectionRules);
          const options = cheaperOptions(dishes, last.unitPrice);
          if (!options.length) {
            send({
              text:
                "I couldn’t find a cheaper " +
                last.query +
                " below ₹" +
                last.unitPrice +
                " with your preferences. Your cart is unchanged.",
            });
            return;
          }
          send({
            dishes: options,
            search: { ...last, alternatives: true, cheapest: true, excluded },
            text:
              "These cost less than ₹" +
              last.unitPrice +
              " per serving. Pick a restaurant or price to " +
              (last.selectedId ? "replace the one in your cart." : "add one."),
          });
          return;
        }
        const initialCart = result.action === "add" ? await tools.call<Cart>("view_cart") : undefined;
        if (initialCart) {
          if (cartVersion !== undefined && cartVersion !== initialCart.cart_version) {
            send({
              cart: initialCart,
              text: "Your cart changed. I’ve refreshed it. What would you like to change?",
            });
            return;
          }
          if (initialCart.constraints) applyLimits(filters, [{ limits: initialCart.constraints }]);
          if (
            result.restaurant &&
            !named &&
            !index &&
            initialCart.restaurant?.name?.toLowerCase() !== result.restaurant.toLowerCase()
          ) {
            send({ kind: "clarify", text: "Which restaurant should I use for this dish?" });
            return;
          }
          const lines = result.items?.length
            ? result.items
            : [result.query, result.secondQuery]
                .filter((q): q is string => !!q)
                .map((query) => ({ query, quantity: result.quantity ?? 1 }));
          const useMenu =
            (lines.length === 1 &&
              !!restaurantId &&
              !choices.length &&
              !result.checkout &&
              !result.pick) ||
            lines.length > 2 ||
            (lines.length === 2 && !!restaurantId && !addingPrevious) ||
            result.items?.some((i) => i.quantity !== 1) ||
            (initialCart.restaurant && lines.length) ||
            result.items?.length === 1;
          if (
            useMenu &&
            !best &&
            !result.both &&
            !result.position &&
            (!last?.alternatives || lines.length > 1) &&
            lines.length
          ) {
            const meal = await addMeal(tools, initialCart, lines, filters, restaurantId, cheapest);
            if ("text" in meal) send({ ...meal, kind: "unavailable" });
            else if (meal.edit) send({ text: meal.prompt, spiceOffer: issueOffer(token, meal) });
            else
              send({
                cart: meal.cart,
                checkout: !!result.checkout,
                filters,
                text:
                  "Updated your cart.\n" +
                  bill(meal.cart) +
                  (meal.cart.exceeds_budget
                    ? "\nThis is above your usual ₹" + profile.budget + " budget."
                    : "") +
                  "\nSay “review my order” to check out.",
              });
            return;
          }
        }
        let pair: Choice[] | undefined;
        if (
          result.secondQuery &&
          result.query &&
          !result.both &&
          (result.action === "search" || result.action === "add")
        ) {
          const match = await findPair(
            tools,
            filters,
            result.query,
            result.secondQuery,
            selectionRules,
            result.quantity ?? 1,
          );
          if (!match) {
            send({
              text: named
                ? "I couldn’t find both dishes at " +
                  named +
                  " with your preferences. Your cart is unchanged."
                : repeat
                  ? "I couldn’t find another restaurant offering both dishes with your preferences. Would you like to change the dishes?"
                  : "I couldn’t find both dishes together at one restaurant within your preferences. Which dish should I look for separately?",
            });
            return;
          }
          if (result.action === "search") {
            send({
              dishes: match.dishes,
              search: { ...search, total: match.total },
              text:
                (cheapest
                  ? repeat
                    ? "Lowest total at another restaurant · "
                    : "Lowest total · "
                  : "I found both at ") +
                match.dishes[0]!.restaurant +
                " · ₹" +
                match.total +
                " including delivery." +
                (repeat && cheapest && last.total && match.total >= last.total
                  ? match.total === last.total
                    ? " This matches the previous price."
                    : " That’s ₹" + (match.total - last.total) + " more than the previous option."
                  : "") +
                " Say “add both” or choose one.",
            });
            return;
          }
          pair = match.dishes;
        }
        if (result.action && result.action !== "search") {
          const cart = initialCart ?? (await tools.call<Cart>("view_cart"));
          if (result.action === "cart") {
            send({ cart, text: cart.item_count ? bill(cart) : "Your cart is empty." });
            return;
          }
          if (cartVersion !== undefined && cartVersion !== cart.cart_version) {
            send({ cart, text: "Your cart changed. I’ve refreshed it. What would you like to change?" });
            return;
          }
          let id: string;
          let choice: Choice | undefined;
          let selected: Dish | undefined;
          let swap: Cart["items"][number] | undefined;
          if (result.action === "add") {
            const selecting =
              last?.alternatives &&
              !result.both &&
              !result.secondQuery &&
              !best &&
              (!result.query || sameMeal || selectAlternative || result.position !== undefined);
            if (selecting) {
              const price = result.choicePrice;
              applyLimits(filters, choices);
              const { dishes } = await catalogue(tools, filters, last.query, "", selectionRules);
              const available = choices.flatMap((c, index) =>
                dishes.filter(
                  (d) =>
                    d.id === c.id &&
                    (last.unitPrice === undefined || d.price < last.unitPrice) &&
                    (c.price === undefined || d.price === c.price) &&
                    (!restaurantId || restaurantId === d.restaurantId) &&
                    (price === undefined || d.price === price) &&
                    (result.position === undefined || index + 1 === result.position),
                ),
              );
              if (available.length !== 1) {
                send({
                  text: available.length
                    ? "Which restaurant do you mean? " + available.map((d) => d.restaurant).join(", ")
                    : "That doesn’t match a displayed option. Which restaurant or price should I use?",
                });
                return;
              }
              selected = available[0]!;
              if (last.selectedId) {
                swap = cart.items.find((i) => i.dish_id === last.selectedId);
                if (!swap || cart.items.some((i) => i.dish_id === selected!.id)) {
                  send({ text: "The cart has changed. Which item should I replace?", cart });
                  return;
                }
                if (
                  selected.price >= swap.unit_price ||
                  (cart.restaurant?.id !== selected.restaurantId && cart.items.length > 1)
                ) {
                  send({
                    kind: "clarify",
                    text: "That change would raise the price or remove other items. Your cart is unchanged. Which option should I check?",
                  });
                  return;
                }
              }
            } else if (
              best ||
              ((result.pick || result.checkout) && !result.position && !result.both && !pair)
            ) {
              const { dishes } = await catalogue(tools, filters, result.query, result.cuisine, {
                ...selectionRules,
                restaurantId: restaurantId ?? cart.restaurant?.id,
                savoury,
                exhaustive: true,
              });
              selected = dishes
                .filter((d) => d.name.toLowerCase().includes(result.query.toLowerCase()))
                .filter((d) => {
                  const subtotal = cart.subtotal + d.price * (result.quantity ?? 1);
                  return subtotal + (subtotal < 500 ? 40 : 0) <= (filters.max_total ?? Infinity);
                })
                .sort((a, b) =>
                  cheapest ? a.price - b.price : b.rating - a.rating || a.price - b.price,
                )[0];
              if (!selected) {
                send({
                  kind: "unavailable",
                  text: "I couldn’t find that dish with your preferences. Your cart is unchanged.",
                });
                return;
              }
            }
            if (result.both) {
              pair =
                choices.length === 1 && body.previousChoice
                  ? [body.previousChoice, ...choices]
                  : choices;
              if (pair.length !== 2 || pair[0]!.id === pair[1]!.id) {
                send({ text: "Which two dishes should I add? Tell me both names." });
                return;
              }
            }
            if (pair) applyLimits(filters, pair);
            if (pair && pair[0]!.restaurantId !== pair[1]!.restaurantId) {
              const names = pair.map((d) => d.name.split(" (")[0]!);
              const alternative = await findPair(tools, filters, names[0]!, names[1]!, {
                restaurantId: restaurantId ?? cart.restaurant?.id,
              });
              send({
                dishes: alternative?.dishes,
                text: alternative
                  ? "Those dishes are from different restaurants. I found these alternatives together at " +
                    alternative.dishes[0]!.restaurant +
                    ". Check the prices and say “add both” to choose these instead."
                  : "Those dishes are from different restaurants. Your cart is unchanged. Which one would you like?",
              });
              return;
            }
            choice = selected ?? pair?.[0] ?? resolveLine(choices, result.query, result.position);
            if (restaurantId && choice?.restaurantId !== restaurantId) choice = undefined;
            if (choice && body.pendingAdd && result.position !== undefined) {
              result.quantity ??= body.pendingAdd.quantity;
              result.checkout ??= body.pendingAdd.checkout;
            }
            if (!choice && result.query && !result.position) {
              const { dishes } = await catalogue(
                tools,
                filters,
                result.query,
                result.cuisine,
                selectionRules,
              );
              const local = dishes.filter((d) => d.restaurantId === cart.restaurant?.id);
              const pool = local.length ? local : dishes;
              const exact = pool.filter(
                (d) => d.name.toLowerCase() === result.query.trim().toLowerCase(),
              );
              const options = cheapest ? pool.slice(0, 1) : exact.length ? exact : pool;
              if (!options.length) {
                send({
                  kind: "unavailable",
                  text: "I couldn’t find that dish with your current preferences. What else would you like?",
                });
                return;
              }
              if (options.length > 1) {
                send({
                  text:
                    "Which one should I add" +
                    (result.quantity && result.quantity > 1 ? " × " + result.quantity : "") +
                    "? You can say “the first one”.",
                  pendingAdd: { quantity: result.quantity ?? 1, checkout: !!result.checkout },
                  dishes: options.slice(0, 6),
                });
                return;
              }
              choice = options[0];
            }
            if (restaurantId && choice?.restaurantId !== restaurantId) {
              send({
                text: "I couldn’t match that selection to " + named + ". Your cart is unchanged.",
              });
              return;
            }
            if (!choice) {
              send({ text: "Which dish should I add? Tell me its name or its number in the results." });
              return;
            }
            if (
              cart.restaurant &&
              cart.restaurant.id !== choice.restaurantId &&
              !(swap && cart.items.length === 1)
            ) {
              send({
                text: "That’s from a different restaurant. Your cart is unchanged. Use + on the dish to review replacing your cart.",
              });
              return;
            }
            id = choice.id;
            if (!pair) applyLimits(filters, [choice]);
          } else {
            const line = resolveLine(
              cart.items,
              result.action === "swap" ? (result.replaceQuery ?? "") : result.query,
              result.position,
            );
            if (!line) {
              send({
                cart,
                kind: "clarify",
                text: cart.items.length
                  ? "Which item should I change?\n" + bill(cart)
                  : "Your cart is empty. Which dish should I add?",
              });
              return;
            }
            if (result.action === "swap" && cart.restaurant) {
              const menu = await tools.call<{ dishes: Dish[] }>("get_menu", {
                restaurant_id: cart.restaurant.id,
                safe_only: true,
              });
              const old = menu.dishes.find((d) => d.id === line.dish_id);
              const alternatives = await catalogue(tools, filters, result.query, result.cuisine, {
                restaurantId: cart.restaurant.id,
                cheapest,
              });
              const option = alternatives.dishes.find(
                (d) =>
                  !cart.items.some((i) => i.dish_id === d.id) &&
                  (!result.cheaper || d.price < line.unit_price) &&
                  (result.query || !old || d.spice_level < old.spice_level),
              );
              if (!option) {
                send({
                  kind: "unavailable",
                  text: "I couldn’t find a matching replacement at this restaurant. Your cart is unchanged.",
                });
                return;
              }
              selected = option;
              swap = line;
              id = option.id;
            } else id = line.dish_id;
          }
          const current = cart.items.find((i) => i.dish_id === id);
          const quantity = swap?.quantity ?? nextQuantity(result, current?.quantity ?? 0);
          if (
            quantity === undefined ||
            quantity < 0 ||
            (result.action === "add" && result.quantity === 0)
          ) {
            send({ text: "What quantity would you like?" });
            return;
          }
          const other = pair?.[1];
          const updated = await tools.call<Cart>("add_to_cart", {
            dish_id: id,
            ...(swap && {
              swap_out_dish_id: swap.dish_id,
              replace_cart: cart.restaurant?.id !== selected?.restaurantId,
            }),
            ...((restaurantId || selected) && {
              expected_restaurant_id: restaurantId ?? selected?.restaurantId,
            }),
            quantity,
            ...(other && {
              paired_item: {
                dish_id: other.id,
                quantity:
                  (cart.items.find((i) => i.dish_id === other.id)?.quantity ?? 0) +
                  (result.quantity ?? 1),
              },
            }),
            expected_cart_version: cart.cart_version,
            constraints: filters,
          });
          const item = updated.items.find((i) => i.dish_id === id);
          const change = other
            ? "Added both dishes.\n" +
              updated.items
                .filter((i) => i.dish_id === id || i.dish_id === other.id)
                .map((i) => i.quantity + " × " + i.name)
                .join("\n") +
              "\n"
            : item
              ? "Your cart now has " + item.quantity + " × " + item.name + "."
              : "Removed " + current?.name + ".";
          send({
            cart: updated,
            ...(selected && {
              dishes: [selected],
              search: {
                ...search,
                query: selected.name.split(" (")[0]!,
                unitPrice: selected.price,
                selectedId: selected.id,
                alternatives: false,
              },
            }),
            filters,
            checkout: !!result.checkout && updated.item_count > 0,
            text:
              (best && selected
                ? "Highest rated · ★ " + selected.rating + " · "
                : swap
                  ? "Replaced " + swap.name + ". "
                  : "") +
              (result.action === "add" && updated.restaurant ? updated.restaurant.name + " · " : "") +
              change +
              (updated.item_count
                ? " Total with delivery: ₹" +
                  updated.total +
                  "." +
                  (updated.exceeds_budget
                    ? " This is above your usual ₹" + profile.budget + " budget."
                    : "") +
                  " Say “review my order” to check out."
                : " Your cart is empty."),
          });
          return;
        }
        const { dishes: matches } = await catalogue(tools, filters, result.query, result.cuisine, {
          ...selectionRules,
          savoury,
        });
        // Prefer a compatible follow-up when the previous search showed one specific dish.
        if (!cheapest && choices.length === 1 && result.query) {
          const previousRestaurant = choices[0]!.restaurantId;
          matches.sort(
            (a, b) =>
              Number(b.restaurantId === previousRestaurant) -
              Number(a.restaurantId === previousRestaurant),
          );
        }
        const unique = new Set<string>();
        const dishes = matches
          .filter((d) => {
            const base = d.name.split(" (")[0]!;
            const name = result.query ? d.restaurantId + ":" + base : base;
            if (unique.has(name)) return false;
            unique.add(name);
            return true;
          })
          .slice(0, 6);
        send({
          dishes,
          kind: dishes.length ? "suggestions" : "unavailable",
          search: dishes.length === 1 ? { ...search, unitPrice: dishes[0]!.price } : search,
          text: dishes.length
            ? (savoury
                ? "Here are savoury options" +
                  (filters.max_spice !== undefined ? " up to spice " + filters.max_spice + "/5" : "") +
                  (filters.exclude_allergens?.includes("peanut")
                    ? ", excluding dishes marked with peanuts"
                    : "") +
                  ". "
                : "Here’s what I found. ") + "Say “add the first one” or tap +."
            : "I couldn’t find a match nearby. What would you like to change?",
        });
      } catch (error) {
        const messages: Record<string, string> = {
          BUDGET_EXCEEDED:
            "That exceeds the spending limit for this cart. Try a smaller quantity or cheaper dish.",
          DIET_VIOLATION: "This dish doesn’t match your diet.",
          ALLERGEN_VIOLATION: "This dish contains an allergen you avoid.",
          CITY_MISMATCH: "Choose a restaurant in your delivery city.",
          ETA_EXCEEDED: "That would exceed your delivery time limit.",
          RESTAURANT_CLOSED: "That restaurant is closed.",
          CART_CHANGED: "The cart changed. Say “show my cart” to refresh it.",
          RESTAURANT_MISMATCH:
            "That dish doesn’t belong to the requested restaurant. Your cart is unchanged.",
          SPICE_VIOLATION: "That dish is outside your spice range.",
          INCOMPATIBLE_SPICE:
            "The minimum spice setting is above your requested maximum. Please adjust the spice filter.",
          ALLERGEN_CLARIFICATION_REQUIRED:
            "I couldn’t verify that allergen. Which ingredient should I exclude?",
        };
        send({
          kind: "error",
          reason:
            APICallError.isInstance(error) && error.statusCode === 429
              ? "rate_limit"
              : error instanceof ApiError
                ? "commerce"
                : APICallError.isInstance(error)
                  ? "provider_" + (error.statusCode ?? "network")
                  : error instanceof Error && error.name === "AI_NoObjectGeneratedError"
                    ? "invalid_response"
                    : "processing",
          text:
            error instanceof ApiError
              ? (messages[error.message] ??
                "I couldn’t complete that request. Please check your cart and try again.")
              : APICallError.isInstance(error) && error.statusCode === 429
                ? "The language service has reached its request limit. Please wait a minute or browse a cuisine."
                : audio
                  ? "I couldn’t process that recording. Please try again or type your request."
                  : "I couldn’t reach the search assistant. Use a quick pick or browse a cuisine.",
        });
      } finally {
        await tools?.close();
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
  });
}
