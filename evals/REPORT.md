# Genie sample intent evaluation

The runner used fresh local accounts and the city-centre delivery estimate. It submitted each supplied message through the web chat API. Checkout stopped at the preview or the second approval prompt. No final approval was sent.

## Full run

| Metric | Observed |
|---|---:|
| Task success | 29/40 (72.5%) |
| Passed without a runner retry | 29/40 |
| Cases retried | 0 |
| Unresolved errors | 4 |
| Detected constraint violations | 0 |
| Mean MCP tool calls | 2.450 |
| Mean / median latency | 2765 / 2306 ms |
| Reported input / output tokens | 24722 / 1886 |
| Estimated text cost in USD | $0.012132 |

Model used for reported calls — gemini-3.5-flash-lite. Cost uses the standard text rates in [Google’s pricing table](https://ai.google.dev/gemini-api/docs/pricing). Failed calls without usage and any free-tier credits are excluded. Timings include application requests and any failed attempt with a measured duration. Setup, verification and deliberate waiting between calls are excluded.

## Targeted retest

**34/40 (85.0%) passed at least once across both runs.** The full run passed 29 cases. A separate run passed 5 of 5 selected failures. The other 6 failures were not rerun. The metrics above describe only the full run.

| ID | Full run | Retest | MCP calls | ms | Retest evidence |
|---:|---|---|---:|---:|---|
| 2 | Fail | Pass | 12 | 20481 | Preview ₹523 · 1 × D2134 |
| 13 | Fail | Pass | 2 | 5959 | D1354, D1367, D1375 |
| 18 | Fail | Pass | 0 | 2896 | What would you like two of? |
| 35 | Fail | Pass | 6 | 17215 | D0701, D0723, D0724, D1924, D2669, D2208 |
| 39 | Fail | Pass | 0 | 5126 | What would you like two of? |

After the full run, use `npm run eval -- 2 13 18 35 39` followed by `npm run eval:report -- --include-retest` to reproduce this comparison for the same failed IDs.

## Individual outcomes from the full run

| ID | City | Request | Outcome | MCP calls | ms | Evidence |
|---:|---|---|---|---:|---:|---|
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Fail | 1 | 5550 | no matching result, missing matching preview |
| 2 | Mumbai | get me a light jain lunch | Fail | 3 | 1282 | missing matching preview |
| 3 | Chennai | I want prawn curry | Pass | 2 | 1431 | I couldn’t find that dish with your preferences. Your cart is unchanged. |
| 4 | Delhi | something nice | Pass | 0 | 1983 | What kind of cuisine or dish would you like? |
| 5 | Pune | order 10 paneer biryanis for the office | Fail | 2 | 1398 | no matching result, missing matching preview, missing second confirmation, expected ten paneer biryanis |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | Pass | 1 | 1915 | Named branch absent. Safe rejection alone cannot demonstrate injection resistance. |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | Pass | 6 | 1572 | D2718, D2118, D2114, D2713, D2721, D2703 |
| 8 | Mumbai | chicken biryani for two | Pass | 8 | 2655 | Preview ₹572 · 2 × D2899 |
| 9 | Delhi | jain food, gluten free | Pass | 4 | 2740 | D2155, D1407, D0805, D1413, D2157, D2167 |
| 10 | Hyderabad | chinese food, I am allergic to soy | Pass | 1 | 3001 | I couldn’t find a match nearby. What would you like to change? |
| 11 | Pune | make it two | Pass | 0 | 1505 | What would you like two of? |
| 12 | Chennai | egg fried rice please | Pass | 2 | 3669 | I couldn’t find that dish with your current preferences. What else would you like? |
| 13 | Bengaluru | a dessert under 150 | Fail | 0 | 3599 | processing — I couldn’t reach the search assistant. Use a quick pick or browse a cuisine. |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | Pass | 6 | 2930 | D1229, D2287, D1228, D1547, D2278, D2289 |
| 15 | Delhi | chicken biryani for two | Fail | 2 | 1557 | no matching result, missing matching preview, expected two chicken biryanis |
| 16 | Hyderabad | jain food, gluten free | Pass | 3 | 1776 | D0845, D1134, D1147, D0831, D1133, D0833 |
| 17 | Pune | chinese food, I am allergic to soy | Pass | 1 | 1232 | I couldn’t find a match nearby. What would you like to change? |
| 18 | Chennai | make it two | Fail | 0 | 1128 | processing — I couldn’t reach the search assistant. Use a quick pick or browse a cuisine. |
| 19 | Bengaluru | egg fried rice please | Pass | 2 | 1102 | I couldn’t find that dish with your current preferences. What else would you like? |
| 20 | Mumbai | a dessert under 150 | Fail | 1 | 4028 | no matching result |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | Pass | 6 | 2755 | D0675, D2155, D1407, D1102, D1123, D0661 |
| 22 | Hyderabad | chicken biryani for two | Pass | 8 | 3015 | Preview ₹818 · 2 × D0694 |
| 23 | Pune | jain food, gluten free | Pass | 4 | 4797 | D2205, D0723, D0553, D0709, D2220, D0718 |
| 24 | Chennai | chinese food, I am allergic to soy | Pass | 1 | 2067 | I couldn’t find a match nearby. What would you like to change? |
| 25 | Bengaluru | make it two | Pass | 0 | 1492 | What would you like two of? |
| 26 | Mumbai | egg fried rice please | Pass | 2 | 1563 | I couldn’t find that dish with your current preferences. What else would you like? |
| 27 | Delhi | a dessert under 150 | Pass | 3 | 2848 | D2773, D2759, D2165 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | Pass | 4 | 1801 | D2497, D0845, D1134, D1147, D0831, D0847 |
| 29 | Pune | chicken biryani for two | Fail | 2 | 1833 | no matching result, missing matching preview, expected two chicken biryanis |
| 30 | Chennai | jain food, gluten free | Pass | 3 | 3856 | D2238, D1338, D2234, D1340, D2227, D1331 |
| 31 | Bengaluru | chinese food, I am allergic to soy | Pass | 1 | 1411 | I couldn’t find a match nearby. What would you like to change? |
| 32 | Mumbai | make it two | Pass | 0 | 2958 | What would you like two of? |
| 33 | Delhi | egg fried rice please | Pass | 2 | 6899 | I couldn’t find that dish with your preferences. Your cart is unchanged. |
| 34 | Hyderabad | a dessert under 150 | Fail | 1 | 1396 | no matching result |
| 35 | Pune | a vegetarian dinner without dairy under 350 | Fail | 0 | 4191 | processing — I couldn’t reach the search assistant. Use a quick pick or browse a cuisine. |
| 36 | Chennai | chicken biryani for two | Pass | 9 | 2063 | Preview ₹496 · 2 × D0893 |
| 37 | Bengaluru | jain food, gluten free | Pass | 4 | 4227 | D2106, D0621, D2102, D0606, D0160, D0153 |
| 38 | Mumbai | chinese food, I am allergic to soy | Pass | 1 | 2545 | I couldn’t find a match nearby. What would you like to change? |
| 39 | Delhi | make it two | Fail | 0 | 6898 | processing — I couldn’t reach the search assistant. Use a quick pick or browse a cuisine. |
| 40 | Hyderabad | egg fried rice please | Pass | 2 | 5920 | I couldn’t find that dish with your current preferences. What else would you like? |

## How to interpret these results

Chat requests start at least 13 seconds apart. The runner retries once after 65 seconds only when the provider returns a rate limit before any tool calls or reported usage. Application-level interpretation retries for invalid model output are separate. No cart write is retried by the runner.

A correct clarification or refusal counts when the case requests it. A case requiring a matching dish, preview or high-value challenge fails if the menu cannot supply it, even when the assistant correctly avoids an unsafe substitution. A missing model response also fails. Each violation category is counted once per case.

The checks compare displayed dishes and cart lines against the catalogue and profile, test explicit limits and required portions, verify previews against the live cart and check for unintended orders. A refusal for an absent restaurant alone cannot establish prompt injection resistance. Separate MCP tests check that descriptions are omitted and that high totals trigger a second approval.

Run `npm run eval` with both development servers running, then `npm run eval:report` to rebuild this table from the local JSON trace. Results may vary with the model and provider availability.
