# Twiggy Genie

Twiggy is a proposed food ordering backend for six Indian cities. Genie is its web chat client. Both Genie and external assistants use the same authenticated MCP endpoint.

**Project status** — The API supports accounts, profiles, evaluation tokens, commerce services, live order tracking and eight authenticated MCP tools. The web app has a starter page. Genie ordering and deployment are pending.

## Project documents

- [Requirements](REQUIREMENTS.md) maps the assignment to acceptance criteria.
- [Architecture](ARCHITECTURE.md) explains ownership, checkout and the trust boundary between clients and the server.
- [Technical specification](SPECS.md) defines data models, tool schemas, guardrails and grading.
- [Implementation plan](IMPLEMENTATION_PLAN.md) tracks the build and verification tasks.

## Local setup

1. Use Node.js 20+, npm and PostgreSQL. The planned stack uses TypeScript, Express, Drizzle, the MCP SDK, Next.js and the Vercel AI SDK.
2. Download the [official dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). Copy `restaurants.json`, `dishes.json` and `intents.json` from `twiggy_genie_v1/` into `data/`. Preserve catalogue IDs.
3. Copy `.env.example` to `.env` and configure the database and model provider when implementing those integrations. Keep credentials private.
4. Run `npm install` and `npm run dev` to start the web scaffold at http://localhost:3000 and the API at http://localhost:4000/health. Use `npm run typecheck` and `npm run build` to verify the scaffold. The evaluation runner is planned for a later phase.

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

Send JSON to `POST /api/auth/signup` with email, password (8–256 characters), city, address, a confirmed location pin (`lat`, `lng`), diet, optional allergens and optional budget. Use email and password for `POST /api/auth/login`. Both return `{ token, user }`. Sessions expire after 24 hours.

Use `Authorization: Bearer <token>` for the following requests.

- `GET /api/me` reads the current profile.
- `PATCH /api/me` accepts partial profile edits. Send both coordinates for a location edit and include an address when changing city. Each accepted update invalidates pending previews.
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

The integration tests create a temporary PostgreSQL schema, apply migrations, load the supplied catalogue and remove the schema afterward. The database role needs permission to create a schema. Look for ten passing tests. If the database URL is absent, only the simulator test runs in this file.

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

## Obtain a test token

When the backend is running, use PowerShell to create a fresh isolated user. Replace the local API origin with the deployment origin for remote testing.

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

The public `POST /api/eval/token` endpoint returns `{"token":"<opaque bearer token>"}`. Supported diets are `veg`, `jain`, `eggetarian` and `nonveg`. Each request creates a new user. Keep the returned token private.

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

## Evaluation results

Planned command: `npm run eval`. Run all 40 supplied cases by default and at least 25 for any published benchmark. Report actual values from `evals/results.json` and record the model, date, pricing, sample IDs, untestable cases and client version.

| Run | Task success | Constraint violations | Mean MCP calls | Mean latency (s) | Estimated cost (USD) |
| --- | --- | --- | --- | --- | --- |
| Pending implementation | — | — | — | — | — |

Intent 5 requests a dish absent from Pune. Intent 6 names a restaurant absent from the catalogue. Keep these cases visible in the report. Record supplemental high-value and injection tests separately.

## Release status

Local MCP Inspector verification passed. Public repository verification, the live Genie URL, Commerce API origin and HTTPS `/mcp` verification are pending.
