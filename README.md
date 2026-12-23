# Twiggy Genie

Twiggy is a proposed food ordering backend for six Indian cities. Genie is its web chat client. Both Genie and external assistants use the same authenticated MCP endpoint.

**Project status** — The API supports accounts, profiles, evaluation tokens, commerce services, live order tracking and eight authenticated MCP tools. Genie supports search, cart edits and checkout through chat or buttons. Evaluations and deployment are pending.

## Project documents

- [Requirements](REQUIREMENTS.md) maps the assignment to acceptance criteria.
- [Architecture](ARCHITECTURE.md) explains ownership, checkout and the trust boundary between clients and the server.
- [Technical specification](SPECS.md) defines data models, tool schemas, guardrails and grading.
- [Implementation plan](IMPLEMENTATION_PLAN.md) tracks the build and verification tasks.

## Local setup

1. Use Node.js 20.9+, npm and PostgreSQL. The stack uses TypeScript, Express, Drizzle, the MCP SDK, Next.js and the Vercel AI SDK.
2. Download the [official dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). Copy `restaurants.json`, `dishes.json` and `intents.json` from `twiggy_genie_v1/` into `data/`. Preserve catalogue IDs.
3. Copy `.env.example` to `.env`. Set `DATABASE_URL` and add `GOOGLE_GENERATIVE_AI_API_KEY` for free-text searches. Keep credentials private. The quick picks and cuisine buttons also work without a model key.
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

For local grading with a test database, start the API from PowerShell with `$env:TWIGGY_ENABLE_EVAL = 'true'` followed by `npm run dev`. Stop the process and use `Remove-Item Env:TWIGGY_ENABLE_EVAL` before restarting in normal mode. For remote testing, replace the local API origin below with the grading origin.

```powershell
$baseUrl = 'http://localhost:4000'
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

This endpoint deliberately allows automated testers to place simulated orders through MCP without registering. Request a fresh evaluation token if you have one from before guest checkout was restricted. Keep this endpoint isolated from any real payment or fulfilment system.

## Phase 4 — Verify with MCP Inspector

![MCP client obtaining a token, discovering tools and making authenticated commerce requests](docs/diagrams/mcp.png)

[Mermaid source](docs/diagrams/mcp.mmd)

Start the backend with `npm run dev -w @twiggy/api`. Run the PowerShell token example above in a second terminal. In that same terminal, list the tools and check your cart with the official Inspector CLI.

```powershell
$mcpUrl = "$baseUrl/mcp"
npx --yes @modelcontextprotocol/inspector@2.13.0 --cli $mcpUrl --transport http --header "Authorization: $($headers.Authorization)" --method tools/list
npx --yes @modelcontextprotocol/inspector@2.13.0 --cli $mcpUrl --transport http --header "Authorization: $($headers.Authorization)" --method tools/call --tool-name view_cart
```

Expect eight input and output schemas and an empty cart for a fresh user. Use the same token for subsequent calls. Each request authenticates independently and PostgreSQL retains the user's cart. The stateless Streamable HTTP transport handles MCP messages through POST. Authenticated GET and DELETE return 405 because the server has no persistent MCP stream or transport session. Order tracking uses a separate SSE endpoint.

Browser requests must originate from `APP_ORIGIN` or an exact origin in `MCP_ALLOWED_ORIGINS`. The CLI works with the default settings.

Local verification used MCP Inspector CLI 2.13.0 to call all eight tools, check a second user's empty cart and confirm cancellation. Run `npm test -- apps/api/tests/mcp.test.ts` to repeat the SDK integration test with PostgreSQL. It also covers rejected orders, revoked access, high-value confirmation and delivery with simulated elapsed time.

Select Streamable HTTP and connect to `http://localhost:4000/mcp` with the header `Authorization: Bearer <token>`. Inspect the advertised input and output schemas. Use the Bengaluru profile above for this walkthrough.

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

If a single extra dish is unavailable at the current spice limit, Genie checks the same restaurant for the mildest eligible version above that limit. It keeps the other filters, including peanut exclusions. Genie shows the price and proposed spice change. “I can handle that” repeats the question. Type “yes” to change the limit for this cart and add the dish, or “no” to leave it unchanged. The offer expires after five minutes or a cart change. Placing an order still needs its own preview and approval.

### Reviewing and placing an order

1. Sign in, start a new chat with an empty cart and type “South Indian”. Try “Add the second one” or name a dish directly, such as “Add a masala dosa”. If several options match, pick one from the results.
2. Say “Make it two” to set the quantity to two, or “Add one more” to increase it by one. With multiple dishes, name the dish you want to change. You can also say “Remove it” or “Show my cart”.
3. Type “Place my order”. Review the items, fees, total, delivery address and ETA. Type “no” to stop and keep the cart, or “yes” to approve. A change requires a fresh preview. Above ₹2,000, Genie asks for a second “yes”.

Genie handles common follow-ups locally on the web server. For other phrasing it sends the request and up to five previous user messages to Gemini. The model suggests an action and filters. Genie reads the current cart with `view_cart` and sends the new quantities and cart version to `add_to_cart`. For a pair, the optional `paired_item` lets the server validate and save both lines together. If either fails, the cart stays unchanged. The version prevents overwriting a more recent edit. The server enforces diet, allergies, delivery city and explicit spending limits. A default budget triggers a warning. The model never receives the session token or confirmation IDs. Only the separate approval flow calls `place_order`.

Set `GENIE_MODEL` in the root `.env` to choose a Gemini model and restart the web server. If `gemini-2.5-flash` responds with HTTP 404, Genie retries the search with `gemini-3.5-flash-lite`. Provider usage may incur charges.

### Voice input

1. On localhost or HTTPS, tap the microphone and allow browser access. Wait for **Listening** before speaking.
2. Say “Show me a spicy vegetarian dosa under ₹400”. Select **Send to Gemini** within 30 seconds. To discard the recording, select **×** or press Escape. Leaving the tab or reaching the time limit also discards an unsent recording.
3. Check the transcript and expand **View activity**. Voice can search, edit the cart or request a preview. Type “yes” after the preview or use the cart checkout buttons to approve.

Genie sends the audio through `/api/chat` to the configured Gemini model along with recent conversation context. The model must support audio input. It returns the transcript and intended action together. If the structured response fails, Genie can retry transcription separately and process the transcript as text. This can incur extra provider charges. Twiggy does not save raw recordings. The transcript appears in local chat history.

Favourites and recent chats use local storage, separated by user ID. Use a private browser window on a shared computer. Account profiles, carts and order records live in PostgreSQL.

### Order history and invoices

Open **My orders** and select **View invoice**. The authenticated `GET /api/orders` endpoint reads only the current account’s orders. Saved order lines preserve dish names, quantities and unit prices across menu changes. The invoice includes the original delivery address, subtotal, delivery fee, total and any simulated cancellation refund. Select **Print or save as PDF** to keep a copy. These simulated receipts are not tax invoices.

## Evaluation results

Planned command: `npm run eval`. Run all 40 supplied cases by default and at least 25 for any published benchmark. Report actual values from `evals/results.json` and record the model, date, pricing, sample IDs, untestable cases and client version.

| Run | Task success | Constraint violations | Mean MCP calls | Mean latency (s) | Estimated cost (USD) |
| --- | --- | --- | --- | --- | --- |
| Pending implementation | — | — | — | — | — |

Intent 5 requests a dish absent from Pune. Intent 6 names a restaurant absent from the catalogue. Keep these cases visible in the report. Record supplemental high-value and injection tests separately.

## Release status

Local MCP Inspector verification passed. Public repository verification, the live Genie URL, Commerce API origin and HTTPS `/mcp` verification are pending.
