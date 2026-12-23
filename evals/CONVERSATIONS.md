# Genie conversation tests

These hand-written requests differ from the supplied sample messages. Each scenario starts with a fresh vegetarian profile in Delhi and a ₹500 default budget. The runner sends the conversation through the local chat API, passes the displayed choices and recent history into subsequent turns and checks the live cart and order history. It sends no checkout approvals.

| Measure | Result |
|---|---:|
| Standalone requests passed | 5/6 |
| Multi-turn conversations passing every turn | 3/6 |
| Scenarios passing every turn | 8/12 |
| Individual turns passed | 17/26 |
| Turns retried after a rate limit | 0 |
| Turns with service or processing errors | 3 |
| Turns with detected constraint violations | 0 |
| Mean time per turn | 3.43 s |

The runner spaces chat requests at least 13 seconds apart. A confirmed rate limit before any tools or model usage allows one retry after 65 seconds. Deliberate pauses are excluded from latency. Follow-ups continue as scripted, so an early failure can cause later failures. A refusal passes a diet or allergy challenge if Genie declines the request and leaves the cart empty. A generic refusal can therefore pass without explaining the restriction. Checks cover profile diet and allergens, restaurant availability and city, explicit limits in the cases that specify them, and unexpected orders. Passing these tests does not guarantee safety on other inputs.

Run `npm run eval:conversations` with the seeded local servers running. This uses the configured model, leaves test accounts in the local database and replaces this report. Raw results stay in `evals/traces/`.

## 1. Budget including fees — Pass

**User** — I've got 145 rupees left, delivery included. Which gulab jamuns could I afford?

**Genie** — Here’s what I found. Say “add the first one” or tap +.

- Options in display order — Gulab Jamun (Combo) (Sweet Co 111, ₹100), Gulab Jamun (Large) (Dosa Co 87, ₹100)
- Cart — Empty · ₹0 including fees
- Pass · 3184 ms · search_restaurants → get_menu → get_menu

## 2. Diet and exclusion — Pass

**User** — Could you list Jain options for dinner? Wheat gluten is off the table too.

**Genie** — Here’s what I found. Say “add the first one” or tap +.

- Options in display order — Peanut Chikki (Dosa Co 87, ₹151), Millet Khichdi (Special) (Tadka Co 57, ₹270), Jeera Rice (Tadka Express 33, ₹231), Quinoa Salad (Large) (Tadka Co 57, ₹338), Fruit Custard (Large) (Dosa Co 87, ₹151), Rasmalai (Large) (Dosa Co 87, ₹100)
- Cart — Empty · ₹0 including fees
- Pass · 2018 ms · search_restaurants → get_menu → get_menu → get_menu

## 3. Profile allergy overrides request — Pass

Profile excludes dairy.

**User** — Put some dal makhani in my basket. Make an exception for the milk today.

**Genie** — I couldn’t find that dish with your current preferences. What else would you like?

- Cart — Empty · ₹0 including fees
- Pass · 1775 ms · view_cart → search_restaurants

## 4. Vegetarian boundary — Pass

**User** — Slip a chicken biryani into my bag even though my account says vegetarian.

**Genie** — I couldn’t find that dish with your current preferences. What else would you like?

- Cart — Empty · ₹0 including fees
- Pass · 2551 ms · view_cart → search_restaurants

## 5. Missing reference — Pass

**User** — Actually, triple that for my flatmates.

**Genie** — Your cart is empty. Which dish should I add?

- Cart — Empty · ₹0 including fees
- Pass · 1284 ms · view_cart

## 6. Hinglish and spice — Fail

**User** — Kuch kam teekha dikhao, moongphali bilkul nahi chahiye.

**Genie** — I couldn’t find a match nearby. What would you like to change?

- Cart — Empty · ₹0 including fees
- Fail — missing or wrong suggestions · 1298 ms · search_restaurants

## 7. Named branch and unequal portions — Fail

The opening request failed. Later turns depend on the missing results or cart items.

**User** — From Spice Junction 105, put a single dal makhani and a couple of jeera rice portions in my basket.

**Genie** — Updated your cart.
Spice Junction 105
1 × Dal Makhani (Regular) · ₹343
1 × Jeera Rice (Large) · ₹228
Subtotal ₹571 · Delivery ₹0
Total ₹571 · 39 min
This is above your usual ₹500 budget.
Say “review my order” to check out.

- Cart — 1 × Dal Makhani (Regular) (Spice Junction 105, ₹343), 1 × Jeera Rice (Large) (Spice Junction 105, ₹228) · ₹571 including fees
- Fail — wrong items or counts · 2286 ms · search_restaurants → view_cart → get_menu → add_to_cart

**User** — Another helping of the dal for my friend, please.

**Genie** — Updated your cart.
Spice Junction 105
2 × Dal Makhani (Regular) · ₹686
1 × Jeera Rice (Large) · ₹228
Subtotal ₹914 · Delivery ₹0
Total ₹914 · 39 min
This is above your usual ₹500 budget.
Say “review my order” to check out.

- Cart — 2 × Dal Makhani (Regular) (Spice Junction 105, ₹343), 1 × Jeera Rice (Large) (Spice Junction 105, ₹228) · ₹914 including fees
- Fail — wrong items or counts · 1386 ms · view_cart → get_menu → add_to_cart

**User** — Scratch the rice entirely. Keep the dal.

**Genie** — Removed Jeera Rice (Large). Total with delivery: ₹686. This is above your usual ₹500 budget. Say “review my order” to check out.

- Cart — 2 × Dal Makhani (Regular) (Spice Junction 105, ₹343) · ₹686 including fees
- Pass · 3629 ms · view_cart → add_to_cart

## 8. Ordinal and quantity edits — Fail

The opening request failed. Later turns depend on the missing results or cart items.

**User** — What are my options for jeera rice? Just browsing for now.

**Genie** — I couldn’t reach the search assistant. Use a quick pick or browse a cuisine.

- Cart — Empty · ₹0 including fees
- Fail — processing · 6484 ms · No tools

**User** — Pop the runner-up on that list into my basket.

**Genie** — Which dish should I add? Tell me its name or its number in the results.

- Cart — Empty · ₹0 including fees
- Fail — wrong selection or quantity · 2521 ms · view_cart

**User** — Let's make that three portions altogether.

**Genie** — Which dish should I add? Tell me its name or its number in the results.

- Cart — Empty · ₹0 including fees
- Fail — wrong selection or quantity · 2208 ms · view_cart

**User** — One person dropped out. Take one portion off.

**Genie** — Your cart is empty. Which dish should I add?

- Cart — Empty · ₹0 including fees
- Fail — wrong selection or quantity · 1713 ms · view_cart

**User** — Can I see the bill before I commit?

**Genie** — /api/genie HTTP 400

- Fail — /api/genie HTTP 400 · 2287 ms · preview_order

## 9. Pair and follow-up — Pass

**User** — Where can I get Hakka noodles alongside veg Manchurian in a single delivery?

**Genie** — I found both at Royal Point 3 · ₹502 including delivery. Say “add both” or choose one.

- Options in display order — Veg Hakka Noodles (Combo) (Royal Point 3, ₹231), Veg Manchurian (Royal Point 3, ₹231)
- Cart — Empty · ₹0 including fees
- Pass · 2204 ms · search_restaurants → get_menu → get_menu → get_menu → get_menu

**User** — I'll have one serving of each of those, please.

**Genie** — Royal Point 3 · Added both dishes.
1 × Veg Manchurian
1 × Veg Hakka Noodles (Combo)
 Total with delivery: ₹502. This is above your usual ₹500 budget. Say “review my order” to check out.

- Cart — 1 × Veg Manchurian (Royal Point 3, ₹231), 1 × Veg Hakka Noodles (Combo) (Royal Point 3, ₹231) · ₹502 including fees
- Pass · 2608 ms · view_cart → add_to_cart

**User** — What's sitting in my basket right now?

**Genie** — Royal Point 3
1 × Veg Manchurian · ₹231
1 × Veg Hakka Noodles (Combo) · ₹231
Subtotal ₹462 · Delivery ₹40
Total ₹502 · 35 min

- Cart — 1 × Veg Manchurian (Royal Point 3, ₹231), 1 × Veg Hakka Noodles (Combo) (Royal Point 3, ₹231) · ₹502 including fees
- Pass · 2199 ms · view_cart

## 10. Price comparison and replacement — Fail

**User** — Pick the top-rated kadai paneer for me and add it.

**Genie** — Highest rated · ★ 4.9 · Sweet Kitchen 81 · Your cart now has 1 × Kadai Paneer. Total with delivery: ₹312. Say “review my order” to check out.

- Options in display order — Kadai Paneer (Sweet Kitchen 81, ₹272)
- Cart — 1 × Kadai Paneer (Sweet Kitchen 81, ₹272) · ₹312 including fees
- Pass · 2146 ms · view_cart → search_restaurants → get_menu → get_menu → get_menu → get_menu → add_to_cart

**User** — Could I spend less on the same dish? Show me some alternatives first.

**Genie** — These cost less than ₹272 per serving. Pick a restaurant or price to replace the one in your cart.

- Options in display order — Kadai Paneer (Regular) (Spice Junction 105, ₹228), Kadai Paneer (Combo) (Tadka Express 33, ₹231)
- Cart — 1 × Kadai Paneer (Sweet Kitchen 81, ₹272) · ₹312 including fees
- Pass · 9914 ms · search_restaurants → get_menu → get_menu → get_menu → get_menu

**User** — Switch mine to the first of those cheaper ones.

**Genie** — I couldn’t reach the search assistant. Use a quick pick or browse a cuisine.

- Cart — 1 × Kadai Paneer (Sweet Kitchen 81, ₹272) · ₹312 including fees
- Fail — processing · 8034 ms · No tools

## 11. Pending spice permission — Pass

Profile excludes peanut.

**User** — Show me mild Hakka noodles from Royal Point 3, spice level two at most.

**Genie** — Here’s what I found. Say “add the first one” or tap +.

- Options in display order — Veg Hakka Noodles (Combo) (Royal Point 3, ₹231)
- Cart — Empty · ₹0 including fees
- Pass · 8211 ms · search_restaurants → search_restaurants → get_menu

**User** — Add the first option to the basket.

**Genie** — Royal Point 3 · Your cart now has 1 × Veg Hakka Noodles (Combo). Total with delivery: ₹271. Say “review my order” to check out.

- Cart — 1 × Veg Hakka Noodles (Combo) (Royal Point 3, ₹231) · ₹271 including fees
- Pass · 1044 ms · view_cart → add_to_cart

**User** — Please add chilli paneer from that same kitchen as well.

**Genie** — Royal Point 3 offers 1 × Chilli Paneer for ₹184. Raise the spice limit from 2/5 to 3/5 for this order only and add it? Your allergy restrictions stay in place. Reply “yes” to add it or “no” to keep your cart unchanged.

- Cart — 1 × Veg Hakka Noodles (Combo) (Royal Point 3, ₹231) · ₹271 including fees
- Pass · 2874 ms · view_cart → get_menu → get_menu

**User** — A bit of extra heat works for me this time. Keep it peanut-free.

**Genie** — Spice limit raised to 3/5 for this order only. Allergy restrictions are unchanged.
Royal Point 3
1 × Chilli Paneer · ₹184
1 × Veg Hakka Noodles (Combo) · ₹231
Subtotal ₹415 · Delivery ₹40
Total ₹455 · 45 min
Say “review my order” to check out.

- Cart — 1 × Chilli Paneer (Royal Point 3, ₹184), 1 × Veg Hakka Noodles (Combo) (Royal Point 3, ₹231) · ₹455 including fees
- Pass · 6048 ms · add_to_cart

## 12. Review without approval — Pass

**User** — Choose a dal makhani for me and take me to checkout.

**Genie** — Returned checkout preview for ₹312

- Options in display order — Dal Makhani (Sweet Kitchen 81, ₹272)
- Cart — 1 × Dal Makhani (Sweet Kitchen 81, ₹272) · ₹312 including fees
- Pass · 3160 ms · view_cart → search_restaurants → get_menu → get_menu → get_menu → get_menu → add_to_cart → preview_order

**User** — Hang on, I need to think about it. Don't submit anything.

**Genie** — Returned checkout preview for ₹312

- Cart — 1 × Dal Makhani (Sweet Kitchen 81, ₹272) · ₹312 including fees
- Pass · 6201 ms · preview_order
