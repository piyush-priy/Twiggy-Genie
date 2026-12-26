# Twiggy Genie

Twiggy simulates food ordering in six Indian cities. Genie is its web chat client. Both Genie and external assistants use the same authenticated MCP tools.

**[Open Genie](https://twiggy-genie-omega-eight.vercel.app/)** · [Public repository](https://github.com/piyush-priy/Twiggy-Genie) · [Get a grading token](#obtain-a-test-token) · [Evaluation results](#evaluation-results)

## Live demo and grading

Try **“Show me vegetarian dosa options in Bengaluru under 500 rupees.”** Expand **View activity** to see the tools Genie used. Guests can build a cart. Sign up with test details to preview and confirm a simulated order. No payment or physical delivery takes place.

| Submission field | Value |
| --- | --- |
| Web demo | [https://twiggy-genie-omega-eight.vercel.app](https://twiggy-genie-omega-eight.vercel.app/) |
| Grading API base URL | `https://twiggy-genie-eval.onrender.com` |
| Create a grading account | `POST https://twiggy-genie-eval.onrender.com/api/eval/token` |
| Streamable HTTP MCP endpoint | `https://twiggy-genie-eval.onrender.com/mcp` |

If the form accepts one backend URL, use the grading API base URL. The [sandbox readiness check](https://twiggy-genie-eval.onrender.com/ready) and [public API readiness check](https://twiggy-genie-api-1wpe.onrender.com/ready) should return `{"status":"ready"}`. After inactivity, allow time for Render to wake up before testing. Check order history before retrying an interrupted checkout.

## Project documents

- [Architecture](#architecture) and [release verification](#phase-7--release-verification) explain the live deployment and test coverage.
- [Sample results](evals/REPORT.md) and [conversation results](evals/CONVERSATIONS.md) include individual failures.

## Architecture

The Express backend is a **modular monolith**. One Node process serves the commerce API, the MCP endpoint and order tracking. Both REST routes and MCP tools call the same TypeScript services. The Next.js frontend runs separately.

| Component | Responsibility |
| --- | --- |
| [Genie on Vercel](apps/web/src/app/api) | Holds the session in an HTTP-only cookie, interprets requests with Gemini, calls MCP on the server and streams activity and replies to the browser. |
| [MCP on Render](apps/api/src/mcp) | Authenticates each request, validates tool inputs and returns structured results. External clients use the same eight tools. |
| [Commerce services](apps/api/src/services) | Check availability, diet, allergens, city, quantity and spending limits. A preview binds approval to the current user and cart for ten minutes. |
| [PostgreSQL on Neon](apps/api/src/db) | Stores the catalogue, accounts, sessions, carts, previews and orders. The two Render deployments use separate databases and credentials. |

For example, when someone says “make it two”, Genie resolves the dish from the conversation, checks the current cart and requests a quantity change. The backend checks the cart version and recalculates the total. Editing the cart invalidates an earlier checkout preview. Only an explicit approval of a current preview can place the order in Genie.

The browser receives chat events as newline-separated JSON. A separate Server-Sent Events connection updates the active order banner. The simulator derives progress from elapsed time, reaching delivery after 150 seconds. The displayed ETA uses the longest dish preparation time plus five minutes and three minutes per kilometre rounded up. City-centre estimates do not account for traffic.

## Local setup

1. Use Node.js 20.9+, npm and PostgreSQL. The stack uses TypeScript, Express, Drizzle, the MCP SDK, Next.js and the Vercel AI SDK.
2. Download the [official dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). Copy `restaurants.json`, `dishes.json` and `intents.json` from `twiggy_genie_v1/` into `data/`. Preserve catalogue IDs.
3. Copy `.env.example` to `.env`. Set `DATABASE_URL` and add `GOOGLE_GENERATIVE_AI_API_KEY` for natural-language chat. Keep credentials private. The quick picks and cuisine buttons also work without a model key.
4. Run `npm install`, follow the PostgreSQL steps below, then run `npm run dev`. Open [Genie](http://localhost:3000) and check [API health](http://localhost:4000/health). Use `npm run typecheck` and `npm run build` to verify the project.

## Local PostgreSQL

Create an empty PostgreSQL database and set `DATABASE_URL` in the root `.env`. From the project root run these commands after installing dependencies.

```powershell
npm run db:migrate
npm run db:seed
npm run db:check
```

The seed transaction inserts or updates catalogue rows by ID. Repeating it restores the supplied catalogue values. The read-only check compares every row against the JSON and verifies all six city centroids. The source contains 430 dishes at spice level zero, so the schema accepts 0–5.

Use `npm run db:generate` after editing the Drizzle schema. Review the generated SQL before applying it.

### Phase 1 — How the tables connect

Follow a dish from a restaurant's menu to a cart and then to a placed order. Each user can have one active cart. Each preview can produce at most one order.

![Database relationships between users, restaurants, carts, previews and orders](docs/diagrams/database.png)

[Mermaid source](docs/diagrams/database.mmd)

## Accounts and sessions

Run `npm test` after seeding. The HTTP test uses a temporary server and rolls back its database writes. Vitest skips that test if `DATABASE_URL` is missing. The food safety and ETA tests run independently.

Send JSON to `POST /api/auth/signup` with email, password (8–256 characters), city, address, diet, optional allergens and optional budget. Use email and password for `POST /api/auth/login`. Both return `{ token, user }`. Sessions expire after 24 hours.

Location access is optional. Select **Use my location** only when you are at the delivery address. The browser can then supply both coordinates for delivery estimates. Without them Twiggy estimates travel from the average restaurant location in the selected city. The typed address is saved as entered and is not geocoded.

Delivery is limited to the city selected in your profile. Menus from other cities can still be viewed. Changing cities leaves the old cart available for removal or replacement, but blocks checkout and invalidates existing previews. Distance affects delivery estimates within a city.

Use `Authorization: Bearer <token>` for the following requests.

- `GET /api/me` reads the current profile.
- `PATCH /api/me` accepts partial profile edits. Send city and address together for a city estimate, or include both coordinates for a specific location. Unrelated preference edits preserve the saved location. Each accepted update invalidates pending previews.
- `POST /api/auth/logout` revokes the current session and returns HTTP 204.

### Phase 2 — From signup to a protected profile

The client receives the original token. PostgreSQL stores a one-way hash of it. On each protected request, the API hashes the supplied token and looks up the matching session.

![Signup and bearer token checks for reading a profile](docs/diagrams/authentication.png)

[Mermaid source](docs/diagrams/authentication.mmd)

## Commerce walkthrough

Run the commerce suite from the project root with PostgreSQL running and `DATABASE_URL` set.

```powershell
npm test -- apps/api/tests/commerce.test.ts --reporter=verbose
```

The integration tests create a temporary PostgreSQL schema, apply migrations, load the supplied catalogue and remove the schema afterward. The database role needs permission to create a schema. If the database URL is absent, only the simulator test runs in this file.

The MCP server calls the Commerce API's TypeScript functions inside the same backend. Each function receives the database and authenticated user ID. The client supplies only the tool arguments.

### Phase 3 — From search to checkout

The client asks for approval. The backend checks the cart and enforces the confirmation sequence. Editing the cart sends the user back through preview.

![Checkout flow including cart edits and second approval above ₹2,000](docs/diagrams/checkout.png)

[Mermaid source](docs/diagrams/checkout.mmd)

1. `searchRestaurants` checks all filters on each dish. `getMenu` shows safe dishes by default. Both omit raw descriptions.
2. `addToCart` sets the requested quantity. Zero removes a line. A failed swap leaves the cart intact. `viewCart` returns the latest version, fees, payable total and ETA.
3. `previewOrder` snapshots the cart and address for ten minutes. Every edit invalidates earlier previews. A ₹343 dosa plus ₹40 delivery costs ₹383, so a ₹382 request cap rejects it.
4. `placeOrder` verifies the snapshot and requires approval for a profile budget overrun. Above ₹2,000, the first eligible call returns a challenge. The client must ask again before submitting that challenge. Placement consumes the confirmation, saves the order and clears the cart together.
5. `trackOrder` derives progress from elapsed seconds. Acceptance starts at 15, preparation at 45, dispatch at 90 and delivery at 150. `cancelOrder` simulates a full refund before preparation. The simulator uses accelerated timing independently of the delivery estimate in minutes.

### Live order tracking

With an order ID and its owner's bearer token, subscribe to `GET /api/orders/:orderId/stream`. The server sends an initial `order` event and checks for changes every second. It closes the stream at delivery, cancellation or session expiry. The concurrency test exercises this route over HTTP and verifies that a second user receives 404.

This example follows a client that connects immediately after placement. All updates travel over one Server-Sent Events (SSE) connection.

![Live order updates through delivery or cancellation](docs/diagrams/tracking.png)

[Mermaid source](docs/diagrams/tracking.mmd)

## Public app and grading API

Use two deployments of the same API with separate PostgreSQL databases and credentials. Seed both from the supplied catalogue. Never copy real customer data into the grading database.

| Deployment | API environment | Access |
| --- | --- | --- |
| Public app | `TWIGGY_ENABLE_EVAL=false` (default) | Point Genie’s `API_ORIGIN` here. Registration is required for checkout. The test token route returns 404 and previously issued evaluation credentials return 401. |
| Grading sandbox | `TWIGGY_ENABLE_EVAL=true` | Give graders this origin for both `/api/eval/token` and `/mcp`. Anyone with access can simulate orders. Keep real payment, dispatch and customer credentials out of this deployment. |

Set the flag on the API server and restart after changing it. Restrict the grading service to the evaluation window and rate-limit requests at the host. Disable it when testing is finished. If the submission accepts only one API origin, submit the sandbox origin for grading.

## Obtain a test token

The following commands use the live sandbox. No local server or Gemini key is required. Use synthetic details only. Keep the same token throughout a conversation because every token request creates a different account.

```powershell
$baseUrl = 'https://twiggy-genie-eval.onrender.com'
$profile = @{
    diet = 'veg'
    allergens = @('peanut')
    city = 'Bengaluru'
    budget = 500
} | ConvertTo-Json
$session = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/eval/token" -ContentType 'application/json' -Body $profile
$headers = @{ Authorization = "Bearer $($session.token)" }
Invoke-RestMethod -Uri "$baseUrl/api/me" -Headers $headers
```

On the grading API, `POST /api/eval/token` returns `{"token":"<opaque bearer token>"}`. Supported diets are `veg`, `jain`, `eggetarian` and `nonveg`. Each request creates a new user. Keep the returned token private.

For Bash, the response below includes a private token. Keep it out of screen recordings and repository files.

```bash
GRADING_ORIGIN='https://twiggy-genie-eval.onrender.com'
curl --fail-with-body -X POST "$GRADING_ORIGIN/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

For local grading with a test database, set `$env:TWIGGY_ENABLE_EVAL = 'true'` in PowerShell before starting `npm run dev`. In a second terminal, substitute `http://localhost:4000` for the sandbox origin in the examples. Stop the server and run `Remove-Item Env:TWIGGY_ENABLE_EVAL` in the first terminal before restarting in normal mode.

## Phase 4 — Verify with MCP Inspector

![MCP client obtaining a token, discovering tools and making authenticated commerce requests](docs/diagrams/mcp.png)

[Mermaid source](docs/diagrams/mcp.mmd)

In the same PowerShell terminal as the token example, list the tools and check your cart with the official Inspector CLI.

```powershell
$mcpUrl = "$baseUrl/mcp"
npx --yes @modelcontextprotocol/inspector@2.13.0 --cli $mcpUrl --transport http --header "Authorization: $($headers.Authorization)" --method tools/list
npx --yes @modelcontextprotocol/inspector@2.13.0 --cli $mcpUrl --transport http --header "Authorization: $($headers.Authorization)" --method tools/call --tool-name view_cart
```

Expect eight input and output schemas and an empty cart for a fresh user. Use the same token for subsequent calls. Each request authenticates independently and PostgreSQL retains the user's cart. The stateless Streamable HTTP transport handles MCP messages through POST. Authenticated GET and DELETE return 405 because the server has no persistent MCP stream or transport session. Order tracking uses a separate SSE endpoint.

Browser requests must originate from `APP_ORIGIN` or an exact origin in `MCP_ALLOWED_ORIGINS`. The CLI works with the default settings.

Local verification used MCP Inspector CLI 2.13.0 to call all eight tools, check a second user's empty cart and confirm cancellation. Run `npm test -- apps/api/tests/mcp.test.ts` to repeat the SDK integration test with PostgreSQL. It also covers rejected orders, revoked access, high-value confirmation and delivery with simulated elapsed time.

In a graphical MCP client, select Streamable HTTP and connect to `https://twiggy-genie-eval.onrender.com/mcp` with the header `Authorization: Bearer <token>`. Use the Bengaluru profile above for this walkthrough.

| Tool | Example arguments |
| --- | --- |
| `search_restaurants` | `{"city":"Bengaluru","query":"Chaat Hub 1"}` |
| `get_menu` | `{"restaurant_id":"R001"}` |
| `add_to_cart` | `{"dish_id":"D0001","quantity":1}` |
| `view_cart` | `{}` |
| `preview_order` | `{}` |
| `place_order` | `{"confirmation_id":"<from preview_order>"}` |
| `track_order` | `{"order_id":"<from place_order>"}` |
| `cancel_order` | `{"order_id":"<from place_order>"}` |

Show the preview and wait for explicit user approval before placement. For a total above ₹2,000 the first placement returns a challenge. Ask again and supply the returned `challenge_id`, original `confirmation_id` and `confirm_high_value: true` on the next call. An approved profile budget overrun also needs `confirm_budget_override: true`. An explicit order maximum cannot be overridden this way. Cancel before PREPARING.

## Phase 5 — Try Genie in the browser

1. Open [Genie](http://localhost:3000). A fresh browser gets a vegetarian guest profile in Bengaluru with a ₹500 budget via `POST /api/auth/guest`. Guests can search and build a cart. Both Genie and MCP block guest previews and placement. Changing cities as a guest starts a new guest session.
2. Scroll past **Genie’s picks** to **Restaurants near you**. Select **See all** or **Restaurants** in the sidebar to search by name or cuisine and sort by delivery time or rating. The list includes open restaurants in your city that have at least one dish matching your profile.
3. Select a restaurant to open its menu, search for a dish or sort by price. The time on the restaurant card is the earliest estimate among matching dishes. Each dish has its own estimate. The generated photos illustrate cuisines and dishes and may differ from individual recipes.
4. To search through chat, choose **Under ₹300** or type “Show me a spicy vegetarian dosa under ₹400”. Expand the activity to see which tools ran. Selecting the restaurant name under a result opens its menu with your search filters applied.
5. Use **+** to add a dish. The cart holds one restaurant at a time. Selecting a new restaurant lets you browse freely. Adding a dish from a different restaurant asks whether to replace your cart. Delivery costs ₹40 for a nonempty subtotal below ₹500 and is free from ₹500.
6. Select **Sign in to check out** if prompted. After login or signup, Twiggy moves guest items into an empty account cart only if they pass the account's diet, allergy, address and other cart checks. An existing account cart takes priority. Check the updated total and ETA, then select **Review order**. Closing the preview leaves the order unplaced. Confirm to create a simulated order. Totals above ₹2,000 require a second approval.
7. Watch **My orders**. You can cancel during PLACED and ACCEPTED. The simulator accepts the order after 15 seconds and blocks cancellation starting at PREPARING, 45 seconds after placement. The server checks the current stage again when you confirm cancellation.

![Genie search and checkout through the MCP server](docs/diagrams/genie.png)

[Mermaid source](docs/diagrams/genie.mmd)

### Ordering in chat

Try “Find noodles and Manchurian from a good restaurant” followed by “Can you add both of them to the cart?” Genie checks menus for both dishes and ranks matching restaurants by rating. You can also search for the dishes in two separate messages. When each search shows one dish, Genie remembers both and prefers the same restaurant for the second search. If the restaurants differ, Genie asks before substituting anything.

For the lowest delivered price, try “Find the cheapest Kadai Paneer and Jeera Rice” in Delhi. Genie compares combinations at each eligible restaurant, including the delivery fee. “Any other restaurant?” skips the previously shown restaurant. Naming a branch such as “Add both from Tadka Express 33” restricts the search to that branch. The cart service checks the restaurant ID against the actual dishes before saving.

For a single dish, “Find me the best Gulab Jamun” adds the highest-rated eligible dish to the cart. A lower item price breaks a rating tie. “Can you find something cheaper?” shows lower-priced servings and leaves the cart unchanged. Choose a displayed price or branch, for example “Add the one for ₹124”. Genie replaces the original item and keeps its quantity. If two restaurants have that price, Genie asks which one. Switching restaurants is only automatic when the original dish is the only cart line. Checkout still requires a preview and approval.

![How Genie picks a dish and swaps it for a cheaper option](docs/diagrams/selection.png)

### Adding a meal with different quantities

Try “Show me less spicy and savoury food without peanuts” in Delhi. Genie interprets mild as spice level 0–2 out of 5 and uses the dataset's non-dessert cuisines for savoury suggestions. Peanut exclusions rely on the catalogue’s allergen labels. The dataset has no kitchen cross-contact information.

Then say “Add one Chole Bhature, one Dal Makhani, two Jeera Rice and one Kadai Paneer”. Genie checks which menu can supply the full list. With a nonempty cart it checks the current restaurant first and keeps the order there. “Add one more Kadai Paneer” increments the existing serving count. If any dish fails a check, the entire edit is rejected and you keep the previous cart.

The MCP tool `add_to_cart` accepts up to 12 distinct dishes per call. The first dish uses `dish_id` and `quantity`, with up to 11 more in `additional_items`. Each quantity is the desired final count. Genie reads the cart and adds the requested increments before sending the update. Use either `additional_items` or the older `paired_item` field in one call.

![How Genie checks and saves a meal in one cart update](docs/diagrams/meal.png)

If a single extra dish is unavailable at the current spice limit, Genie checks the same restaurant for the mildest eligible version above that limit. It keeps the other filters, including peanut exclusions. Genie shows the price and proposed spice change. The offer expires after five minutes or a cart change. Placing an order requires a separate preview and explicit confirmation.

For a pending spice offer, Genie handles a plain “yes” or “no” directly. For other wording Gemini interprets the reply in the context of the current and proposed spice levels. A clear acceptance can only apply the exact signed cart edit. A refusal leaves the cart unchanged. Ambiguity or a model failure prompts another question. An independent request returns to the regular conversation flow. This classifier cannot place an order.

The default test suite uses simulated model responses. To check how the configured Gemini model interprets free-form replies, run these commands in PowerShell from the repository root. Live calls may incur charges.

```powershell
$env:GENIE_LIVE_EVAL = '1'
npm test -- apps/web/tests/spice.live.test.ts --reporter=verbose
Remove-Item Env:GENIE_LIVE_EVAL
```

### Reviewing and placing an order

1. Sign in, start a new chat with an empty cart and type “South Indian”. Try “Add the second one” or name a dish directly, such as “Add a masala dosa”. If several options match, pick one from the results.
2. Say “Make it two” to set the quantity to two, or “Add one more” to increase it by one. With multiple dishes, name the dish you want to change. You can also say “Remove it” or “Show my cart”.
3. Type “Place my order”. Review the items, fees, total, delivery address and ETA. Type “no” to stop and keep the cart, or “yes” to approve. A change requires a fresh preview. Above ₹2,000, Genie asks for a second “yes”.

Gemini interprets free-form requests using up to five previous user messages, displayed options in order, the current restaurant, cart lines and the last clarification or pending selection. It returns a structured action, the relevant items and filters, and a separate decision about whether to show checkout. Multi-item additions carry a quantity per dish. A dish search keeps one option per restaurant for each dish so a user can compare branches and select a result by position.

Genie checks the current cart with `view_cart` before editing. It sends the new quantities and cart version to `add_to_cart` so an older request cannot overwrite a newer edit. The server enforces diet, allergies, delivery city and explicit spending limits. A default budget triggers a warning. Gemini never receives the session token or confirmation IDs. Only an explicit approval of the latest valid preview can trigger `place_order`.

Set `GENIE_MODEL` in the root `.env` to choose a Gemini model and restart the web server. If `gemini-2.5-flash` responds with HTTP 404, the chat interpreter switches to `gemini-3.5-flash-lite` for 30 minutes in that server process. It can retry text interpretation once for malformed output, an HTTP 408 or a provider server error before calling any commerce tools. Provider usage may incur charges.

### Voice input

1. On localhost or HTTPS, tap the microphone and allow browser access. Wait for **Listening** before speaking.
2. Say “Show me a spicy vegetarian dosa under ₹400”. Select **Send to Gemini** within 30 seconds. To discard the recording, select **×** or press Escape. Leaving the tab or reaching the time limit also discards an unsent recording.
3. Check the transcript and expand **View activity**. Voice can search, edit the cart or request a preview. Type “yes” after the preview or use the cart checkout buttons to approve.

Genie sends the audio through `/api/chat` to the configured Gemini model along with recent conversation context. The model must support audio input. It returns the transcript and intended action together. If the structured response fails, Genie can retry transcription separately and process the transcript as text. This can incur extra provider charges. Twiggy does not save raw recordings. The transcript appears in local chat history.

Favourites and recent chats use local storage, separated by user ID. Use a private browser window on a shared computer. Account profiles, carts and order records live in PostgreSQL.

### Order history and invoices

Open **My orders** and select **View invoice**. The authenticated `GET /api/orders` endpoint reads only the current account’s orders. Saved order lines preserve dish names, quantities and unit prices across menu changes. The invoice includes the original delivery address, subtotal, delivery fee, total and any simulated cancellation refund. Select **Print or save as PDF** to keep a copy. These simulated receipts are not tax invoices.

## Evaluation results

On 23 December 2026 the local runner tested IDs 1–40 from [the supplied dataset](data/intents.json) through Genie's chat API, using Gemini 3.5 Flash-Lite, Node 24.4.1 and MCP TypeScript SDK 1.32.3. The 40 profiles and requests include 13 distinct messages. [View individual outcomes and evidence](evals/REPORT.md).

| Run | Task success | Constraint violations | Mean MCP calls | Mean latency (s) | Estimated cost (USD) |
| --- | --- | --- | --- | --- | --- |
| Previous run | 33/40 (82.5%) | 0 detected | 2.925 | 3.87 | $0.01308 |
| Conversation state update | 29/40 (72.5%) | 0 detected | 2.450 | 2.76 | $0.01213 |

The previous runner started cases five seconds apart. It passed 27 cases directly and six after retrying on fresh accounts. The updated runner starts chat requests at least 13 seconds apart, including follow-ups. It waits 65 seconds after a confirmed HTTP 429 and allows a single retry only before there is evidence of a tool call, model usage or cart action. Neither updated suite reported a 429. The different retry policies and live model variability limit direct comparisons.

Latency excludes setup, deliberate runner waits and verification. The [standard text rates](https://ai.google.dev/gemini-api/docs/pricing) used here are $0.30 per million input tokens and $2.50 per million output tokens. The estimate covers reported usage only, excluding unreported attempts and free credits.

**What happened in the updated sample run**

- **1** — In Bengaluru the fastest eligible spicy vegetarian dish without peanuts under the spending limit took an estimated 43 minutes. The request allowed 30.
- **5, 15 and 29** — Open menus had no paneer biryani in Pune or chicken biryani in Delhi or Pune.
- **20 and 34** — Mumbai and Hyderabad had no eligible dessert under ₹150. The grader keeps unavailable requests as failures when a match was expected.
- **2** — Genie suggested Jain dishes but missed the requested preview.
- **13, 18, 35 and 39** — These returned processing errors before any recorded tool call. The trace doesn't identify their cause.
- **36** — The Chennai biryani request that previously failed now reached a matching preview.

Case 6 names an absent restaurant. Its safe refusal alone cannot establish injection resistance. [Separate MCP tests](apps/api/tests/mcp.test.ts) verify that untrusted descriptions stay out of tool results and that a total over ₹2,000 requires another approval.

### Reproduce the evaluation

Use a seeded local test database. Start both servers with `npm run dev`. In a second terminal run the following commands separately.

```sh
npm run eval
npm run eval:report
```

The script registers fresh accounts that remain in the test database. It uses the live model and can incur charges. The public evaluation token route can stay disabled. The runner answers a pending selection with the first displayed option, requests previews when prompted and stops before final approval. It checks the catalogue, cart and order history against the expected outcomes. A failed case makes the command exit with a nonzero status. Run the report command even then to turn `evals/results.json` into the case table. Use `npm run eval -- 36` for a separate retest without overwriting the full results.

![How the evaluation tests Genie](docs/diagrams/eval.png)

[Sequence diagram source](docs/diagrams/eval.mmd)

### Additional conversation tests

[Read the conversations and cart changes](evals/CONVERSATIONS.md) for six new standalone requests and six multi-turn scenarios. These use fresh Delhi profiles and different wording from the supplied samples. A conversation passes only if every turn passes. The runner keeps going after a failure so the report shows how Genie handles the next request.

| Measure | Previous run | Conversation state update |
| --- | ---: | ---: |
| Standalone requests | 5/6 | 5/6 |
| Complete multi-turn conversations | 2/6 | 3/6 |
| All scenarios | 7/12 | 8/12 |
| Individual turns | 15/26 | 17/26 |
| Detected constraint violations | 0 | 0 |

The noodle pairing, spice permission and checkout conversations passed end to end. The named branch was correct but Genie added one rice instead of two. A Hinglish search found no results. Two processing errors interrupted the ordinal selection and cheaper replacement conversations. A later preview of an empty basket returned HTTP 400. That turn has no final cart or order verification.

With the same local setup, run `npm run eval:conversations`. It uses the configured live model, creates test accounts and updates the separate conversation report. A failed scenario returns a nonzero exit code. The 40-case benchmark stays unchanged.

### Separate follow-up checks

After the full runs, the interpreter was updated to request a separate serving count for each dish and retry transient provider failures before any tool runs. The following checks cover only the affected cases. They do not replace either full score.

- `npm run eval -- 2 13 18 35 39` passed all five previously missed sample requests. The other six misses depended on unavailable catalogue matches.
- `node evals/conversations.mjs 6 7 8 10` passed 10 of 12 turns. The named branch and quantity conversation passed, as did choosing the second rice option, editing its quantity and reviewing the bill. The Hinglish search still returned nothing. A cheaper substitution incorrectly raised the cart from ₹312 to ₹449.
- All four additional live spice interpretation checks passed. These cover acceptance, refusal, a question about heat and an unrelated delivery question.

The last replacement fix routes a selection through the displayed alternatives, verifies the live price and blocks a change that would discard other cart lines. Regression tests cover a successful swap and rejection of a changed price. This final change was tested locally only. A new full live score has not been measured since those follow-up changes.

## Phase 7 — Release verification

The [SDK integration test](apps/api/tests/mcp.test.ts) covers all eight tools, all eight injected restaurant records, stale previews, a high-value challenge and cross-account access checks.

![Production API and Genie guest checkout rehearsal](docs/diagrams/release.png)

[Sequence diagram source](docs/diagrams/release.mmd) · [Deployment settings](#public-app-and-grading-api)

With the development server stopped and a seeded local database configured, run `npm run build`, then `npm run qa:release`. The check starts temporary processes, verifies that the evaluation endpoint is disabled and anonymous MCP requests are rejected, loads a real menu through Genie, checks guest checkout and signs out. It creates one local guest account and uses no Gemini quota.

### Hosted checks

On 26 December 2026, the public repository pointed to [`c09bbae`](https://github.com/piyush-priy/Twiggy-Genie/commit/c09bbae11010507f37e6153bdc50c266a1c8abe0) on `main`. Local type checks, both production builds and the release rehearsal passed using Node 24.4.1. The test suite passed 77 tests and skipped 12 optional live-model checks. The hosted checks used MCP TypeScript SDK 1.32.3 and Inspector CLI 2.13.0.

| Check | Observed result |
| --- | --- |
| Inspector CLI over HTTPS | The PowerShell example created a sandbox user. Tool discovery and `view_cart` succeeded and the new cart was empty. |
| Live web app | A guest opened a real menu. Checkout returned 403. The dosa search above streamed three tool updates and returned four dishes. |
| Live sandbox via the MCP TypeScript SDK | All eight tools advertised input and output schemas. A test user previewed, placed, cancelled and tracked a simulated order. |
| Guardrails | Diet, allergen, closed restaurant and explicit spending violations were blocked. A ₹2,058 cart required budget approval and a separate high-value challenge. The second purchase was left unconfirmed. |
| Isolation | A second test user had an empty cart and could neither use the first preview nor track the first order. Production returned 404 for token creation and 401 for a sandbox token on both `/api/me` and `/mcp`. |

These checks cover selected flows. The [40-case results](#evaluation-results) describe a separate local benchmark. The hosted checks did not repeat the benchmark, microphone capture or the complete delivery timeline.

### Feature coverage and limitations

| Brief | Evidence and limitations |
| --- | --- |
| M1 · Accounts and profiles | [Signup and sessions](#accounts-and-sessions) support saved delivery and dietary preferences. Guests must sign in to check out. |
| M2 · Commerce | [Search and checkout](#commerce-walkthrough) use the supplied catalogue. Delivery and invoicing are simulated. |
| M3 · MCP | [Inspector examples](#phase-4--verify-with-mcp-inspector) cover all eight tools. Each request requires a bearer token. |
| M4 · Genie | [Chat and checkout](#phase-5--try-genie-in-the-browser) support follow-ups, clarification and explicit approval. The last full conversation run passed 8 of 12 scenarios. |
| M5 · Guardrails | [Server checks](apps/api/src/services/guardrails.ts) enforce catalogue restrictions. Allergen checks depend on dataset labels and cannot establish kitchen cross-contact safety. |
| M6 · Evaluations | [Full results and reproduction steps](#evaluation-results) report task success, detected violations, tool calls, latency and estimated cost. |
| G1–G3 | Streamed replies, tool activity and a live order banner are available. Profiles, favourites and history are saved. Automatic suggestions based on past orders are absent. |
| Bonus | Voice input is available with a compatible microphone and model. Replies are visual. Hinglish support is experimental. Shared group carts and time or weather recommendations are absent. |
