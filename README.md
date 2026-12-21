# Twiggy Genie

Twiggy is a proposed food ordering backend for six Indian cities. Genie is its web chat client. Both Genie and external assistants use the same authenticated MCP endpoint.

**Project status** — The API supports account creation, sessions, profile updates and evaluation tokens. The seeded catalogue, food safety checks and ETA functions are ready for commerce integration. The web app has a starter page. Commerce endpoints, MCP, Genie ordering and deployment are pending.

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

## Accounts and sessions

Run `npm test` after seeding. The HTTP test uses a temporary server and rolls back its database writes. Vitest skips that test if `DATABASE_URL` is missing. The food safety and ETA tests run independently.

Send JSON to `POST /api/auth/signup` with email, password (8–256 characters), city, address, a confirmed location pin (`lat`, `lng`), diet, optional allergens and optional budget. Use email and password for `POST /api/auth/login`. Both return `{ token, user }`. Sessions expire after 24 hours.

Use `Authorization: Bearer <token>` for the following requests.

- `GET /api/me` reads the current profile.
- `PATCH /api/me` accepts partial profile edits. Send both coordinates for a location edit and include an address when changing city. Each accepted update invalidates pending previews.
- `POST /api/auth/logout` revokes the current session and returns HTTP 204.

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

## Verify with MCP Inspector (planned)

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

Public GitHub repository, live Genie URL, Commerce API origin, HTTPS `/mcp` URL and external client verification are pending. Create the public repository after the brief unlocks. Replace planned commands with verified setup instructions before release.
