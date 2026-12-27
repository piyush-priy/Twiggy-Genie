# Twiggy Genie architecture

[Project overview](README.md) · [Live app](https://twiggy-genie-omega-eight.vercel.app/) · [Test the sandbox](README.md#connect-an-mcp-client)

Twiggy runs a Next.js web app and a **modular monolith** for commerce. One Express process handles authentication, MCP requests and order tracking. The commerce modules share a PostgreSQL database so a single transaction can validate a cart, consume a confirmation, create an order and clear the cart.

Genie and external assistants use the same eight MCP tools. Gemini interprets requests for Genie. The commerce service determines what can be purchased, at what price and by whom.

## Reading guide

| Design question | Where to start |
| --- | --- |
| How does Genie understand “make it two” or “something cheaper”? | [Conversation and cart edits](#from-a-message-to-a-cart-edit) |
| What can a guest, a registered user or an evaluator do? | [Identity](#identity-and-isolation) · [MCP contract](#mcp-contract) |
| How are delivery estimates, budgets and dietary limits enforced? | [Pricing and ETA](#catalogue-and-delivery-estimates) · [Guardrails](#guardrails-and-cart-consistency) |
| What happens if two tabs edit the same cart or an approval is reused? | [Cart versions](#concurrent-edits) · [Checkout](#checkout-and-confirmation) |
| How does an order move from placement to delivery? | [Tracking and invoices](#order-tracking-and-invoices) |
| How do the live demo and automated tests stay separate? | [Deployment](#deployment-and-recovery) · [Evaluation](#evaluation-method) |

## Request paths

**Genie** runs in the browser and on a Next.js server. The browser sends a message to Next.js. Next.js asks Gemini to identify the intended action, then calls the commerce API with the signed-in user's credentials. An **external MCP client** handles its own conversation and calls the commerce API directly.

```text
Browser ──► Next.js ──► Gemini (intent interpretation)
               │
               ├──► /api/* ───┐   Profile, history and tracking
               │              │
               └──► /mcp ─────┤   Search, cart and orders
                      ▲       │
External assistant ───┘       ▼
                         Express API
                              │
                        Commerce rules
                              │
                          Drizzle ORM
                              │
                          PostgreSQL
```

Both paths reach the same Express application within an environment. The live site points to the public instance. Automated graders call an isolated instance with a separate database.

### Component responsibilities

| Boundary | Responsibility | Implementation |
| --- | --- | --- |
| Browser | Displays dishes, the live cart, tool activity, checkout and the current order | [Genie component](apps/web/src/components/Genie.tsx) |
| Next.js | Reads the session cookie, interprets chat, calls tools and forwards order events | [Web routes](apps/web/src/app/api) · [MCP client](apps/web/src/lib/backend.ts) |
| Express | Resolves the caller, validates inputs, routes tools and authorizes access to orders | [Application](apps/api/src/app.ts) · [MCP server](apps/api/src/mcp/server.ts) |
| Commerce | Applies catalogue rules and transaction boundaries to each operation | [Services](apps/api/src/services) |
| PostgreSQL | Persists accounts, sessions, catalogue data, carts, previews and order snapshots | [Schema](apps/api/src/db/schema.ts) · [Migrations](apps/api/src/db/migrations) |

### Why one commerce backend?

Placing an order changes several records together. If saving the order lines fails, the user should still have their cart and a usable confirmation until it expires. A PostgreSQL transaction rolls back the entire operation on failure. Keeping checkout, cart and order logic in one application also lets the web client and other assistants share the same checks. The trade-off is that these modules deploy and scale together.

## From a message to a cart edit

A conversation carries two kinds of information. The order of displayed suggestions tells Genie what “the second one” refers to. The database tells Genie which dishes the user actually has in the cart. A suggestion can still appear in chat after a user changes their cart in another tab.

![Genie interprets a request, calls MCP tools and waits for checkout approval](docs/diagrams/genie.png)

[Open full-size diagram](docs/diagrams/genie.png) · [Mermaid source](docs/diagrams/genie.mmd)

Consider “Make it two” after a user adds a dosa.

1. The browser sends the message and recent context to `POST /api/chat`. Context includes displayed choices in order, the current selection and earlier messages. The [interpreter](apps/web/src/lib/intent.ts) asks Gemini for a structured action and quantities.
2. Genie resolves the reference against the current conversation. If more than one line could be meant, it can ask which dish to change. A named restaurant constrains selection to that branch.
3. Genie calls `view_cart`. “Make it two” sets a final count of two. “Add two more” adds two to the current count. Both become an absolute quantity in `add_to_cart`.
4. The tool receives the dish ID, quantity, restrictions and expected cart version. The API checks the proposed cart under a lock. An intervening edit produces `CART_CHANGED` so Genie can fetch the new state.
5. The chat route streams newline-delimited JSON (`application/x-ndjson`). The browser renders tool activity and the resulting cart. Only a later checkout approval can authorize placement.

The [voice input](apps/web/src/components/useVoiceInput.ts) sends a recording to the chat route after the user selects **Send to Gemini**. The transcript enters the same ordering flow. Voice can request a preview. Final approval uses typed input or the checkout controls.

### Resolving follow-up messages

| User message | Context Genie needs | Result |
| --- | --- | --- |
| “Add the second one” | The last displayed list in its original order | Select the corresponding dish and restaurant IDs. |
| “Make it two” | The selected cart line | Set its quantity to two. If the target is unclear, ask which line. |
| “Add two more” | The selected line and its live quantity | With one serving already in the cart, request three in total. |
| “Find something cheaper” | The previous dish and price | Show lower-priced choices and wait for a selection. |
| “I can handle that” | A pending spice offer | Evaluate consent for that change only. Checkout still needs its own approval. |

### Multiple dishes

For “one Chole Bhature and two Jeera Rice”, Genie checks which restaurant can provide both dishes and sends both quantities in one edit. With an existing cart it checks that restaurant first. If a required dish fails validation, the transaction preserves the previous cart.

![Multi-item meal selection and a single cart update](docs/diagrams/meal.png)

[Open full-size diagram](docs/diagrams/meal.png) · [Mermaid source](docs/diagrams/meal.mmd) · [Meal logic](apps/web/src/lib/meal.ts)

### Cheaper alternatives

For a “best” request, Genie ranks eligible dishes by rating and breaks ties by price. A follow-up asking for something cheaper shows alternatives. Choosing by position, branch or price refers to the displayed choices. The replacement logic verifies the live price and protects unrelated cart lines.

![Selection and replacement of a single dish](docs/diagrams/selection.png)

[Open full-size diagram](docs/diagrams/selection.png) · [Mermaid source](docs/diagrams/selection.mmd) · [Search logic](apps/web/src/lib/search.ts)

### A change of spice preference

When a dish exceeds the requested heat level, Genie can offer a specific change for the current cart. A signed offer expires after five minutes and includes the intended edit. Accepting it raises the spice ceiling for that edit while preserving dietary and allergen restrictions. The [spice decision](apps/web/src/lib/spiceDecision.ts) has no authority to place an order.

## Identity and isolation

The API derives the user ID from the session on every protected request. Tools do not accept a caller-supplied user ID. Cart and order lookups include ownership checks, including when subscribing to order events.

| Account | Creation | Capabilities |
| --- | --- | --- |
| Guest | `POST /api/auth/guest` | Browse and edit a cart. Preview and placement return `SIGN_IN_REQUIRED`. |
| Registered | `POST /api/auth/signup` or `POST /api/auth/login` | Save a profile, check out, view invoices and track or cancel owned orders. |
| Evaluation | `POST /api/eval/token` on the sandbox | Create a fresh profile for automated MCP ordering without a password. |

[Authentication](apps/api/src/services/auth.ts) uses salted scrypt password hashes. The server generates a random bearer token and stores its SHA-256 digest in `sessions`. A session expires after 24 hours or on logout. Genie keeps the token in an HTTP-only cookie marked Secure in production. The server-side MCP client attaches the bearer header. The model does not receive the token or checkout IDs.

`GET /api/me` returns the current profile. `PATCH /api/me` updates preferences and invalidates outstanding previews. When a guest signs in, an existing account cart takes precedence. Transferring a guest cart into an empty account cart requires revalidation against the account profile.

![Sign-up, session creation and an authenticated profile request](docs/diagrams/authentication.png)

[Open full-size diagram](docs/diagrams/authentication.png) · [Mermaid source](docs/diagrams/authentication.mmd)

## MCP contract

The [Streamable HTTP server](apps/api/src/mcp/server.ts) accepts authenticated `POST /mcp` requests. Each request creates a stateless transport with tools bound to the authenticated user. The database carries cart state between requests. Authenticated GET and DELETE return 405 because there is no persistent MCP transport session. Requests with an Origin header must match `APP_ORIGIN` or an entry in `MCP_ALLOWED_ORIGINS`.

Use the [sandbox token example](README.md#create-a-test-user) for the following Bengaluru example. Replace placeholders with the IDs returned by earlier calls. Cancellation is optional and requires a user request.

| Tool | Example input | Result |
| --- | --- | --- |
| `search_restaurants` | `{"city":"Bengaluru","query":"Chaat Hub 1"}` | Matching restaurants with estimated delivery times |
| `get_menu` | `{"restaurant_id":"R001"}` | Dishes with IDs, prices and dietary information |
| `add_to_cart` | `{"dish_id":"D0001","quantity":1,"constraints":{"max_total":500}}` | Updated lines, cart version, fees and total |
| `view_cart` | `{}` | Current cart and restrictions |
| `preview_order` | `{}` | Reviewed bill, address, ETA, expiry and `confirmation_id` |
| `place_order` | `{"confirmation_id":"<from preview>"}` | Order ID or an additional confirmation challenge |
| `track_order` | `{"order_id":"<from placement>"}` | Current status and timeline |
| `cancel_order` | `{"order_id":"<from placement>"}` | Cancellation status and simulated refund if still eligible |

[Tool registration](apps/api/src/mcp/tools.ts) publishes input and output schemas. Successful calls return validated `structuredContent` and the same JSON as text. Commerce errors set `isError` and return a machine-readable `error_code`. An HTTP 200 alone does not establish that a tool succeeded.

![An external client obtains a token and calls tools over MCP](docs/diagrams/mcp.png)

[Open full-size diagram](docs/diagrams/mcp.png) · [Mermaid source](docs/diagrams/mcp.mmd) · [Output schemas](apps/api/src/mcp/outputs.ts)

### Handling unsuccessful calls

A client should inspect both the HTTP response and the tool result. For example, a missing bearer token produces HTTP 401 before a tool runs. A valid session can still receive a tool error because a dish is ineligible or the cart has changed.

| Tool error | How the client should respond |
| --- | --- |
| `ALLERGEN_VIOLATION` or `DIET_VIOLATION` | Keep the cart unchanged and suggest an eligible dish. |
| `ALLERGEN_CLARIFICATION_REQUIRED` | Ask which allergen the user means before proceeding. |
| `RESTAURANT_CLOSED` or `CITY_MISMATCH` | Search open restaurants in the delivery city. |
| `DIFFERENT_RESTAURANT_IN_CART` | Show the restaurant change and ask before replacing the cart. |
| `BUDGET_EXCEEDED` or `ETA_EXCEEDED` | Find a cheaper or faster option within the requested limits. |
| `PREVIEW_STALE` or `CONFIRMATION_EXPIRED` | Obtain a new preview, show the updated bill and ask for approval again. |

## Catalogue and delivery estimates

The seed process preserves the [dataset](data/README.md) identifiers, including `R001` and `D0001`. It imports 120 restaurants and 3,000 dishes across Bengaluru, Chennai, Delhi, Hyderabad, Mumbai and Pune. `npm run db:check` compares the imported data with the JSON files and verifies the six city centres.

[Search](apps/api/src/services/catalog.ts) combines restaurant filters with matching dishes. By default it selects open restaurants in the user's city and sorts them by the fastest matching dish. The menu defaults to safe dishes. A client can request `safe_only: false` to see warnings. Visibility never makes an ineligible dish orderable.

The [ETA calculation](apps/api/src/services/eta.ts) uses the straight-line distance between the restaurant and the delivery coordinates. Without coordinates, the city estimate uses the average restaurant location. Typed addresses are saved as entered and are not geocoded.

```text
travel minutes = 5 + ceil(3 × distance in kilometres)
cart ETA       = longest dish preparation time + travel minutes
payable total  = sum(unit price × quantity) + delivery fee
```

Delivery costs ₹40 on a nonempty subtotal below ₹500 and is free from ₹500. For example, one ₹343 dosa totals ₹383. Two cost ₹686 with free delivery. A ₹500 order limit therefore blocks the quantity change even though each serving costs less than ₹500.

## Guardrails and cart consistency

The API evaluates constraints on the server. The same checks apply when an external client calls a tool directly.

| Rule | Enforcement |
| --- | --- |
| Dietary profile | Jain requires a vegetarian dish marked Jain-friendly. Vegetarian excludes egg and meat. Eggetarian allows vegetarian and egg dishes. Nonvegetarian profiles still respect allergens. |
| Allergens | Normalize aliases such as groundnut and peanut. Merge profile exclusions with request exclusions. An unknown allergen requires clarification. Catalogue labels cannot establish kitchen cross-contact safety. |
| Location and availability | Users can inspect another city's menu. A positive cart edit or checkout requires an open restaurant in the delivery city. |
| Budget and time | `max_price` filters individual dishes. `max_total` applies to the entire payable amount. `max_eta` limits minutes. A saved default budget can be exceeded with explicit approval. A hard order limit cannot be overridden at checkout. |
| Untrusted catalogue text | The [public restaurant projection](apps/api/src/services/commerce.ts) excludes descriptions, including embedded instructions. The [MCP tests](apps/api/tests/mcp.test.ts) cover all eight injected restaurant records. |

The [cart service](apps/api/src/services/cart.ts) locks the account before creating or loading its single active cart. It then locks the cart and its lines. Setting a quantity to zero removes a line. A single edit accepts one main dish and up to eleven `additional_items`. Replacing a restaurant requires an explicit replacement request.

### Concurrent edits

The API verifies `expected_cart_version` when supplied. A successful edit advances the version and invalidates existing previews. A failed transaction preserves the old cart.

Suppose two tabs read cart version 7. Tab A changes a quantity, creating version 8. Tab B tries to replace a dish using `expected_cart_version: 7`. The service returns `CART_CHANGED` before writing anything. The client can then call `view_cart` and resolve the request against version 8. This check matters even with database locks because a tab can hold an old view long after a transaction finishes.

### What survives a session

PostgreSQL stores account profiles, sessions, carts and order history. Genie keeps favourites and recent chat history in browser storage keyed by user ID. Order lines preserve names, prices and quantities for later invoices, even if catalogue prices change.

![Relationships among users, menus, carts, confirmations and orders](docs/diagrams/database.png)

[Open full-size diagram](docs/diagrams/database.png) · [Mermaid source](docs/diagrams/database.mmd)

## Checkout and confirmation

[Checkout](apps/api/src/services/orders.ts) separates reviewing the bill from committing the order. Genie displays the preview and waits for a later explicit approval. An external assistant must collect that approval itself. The server can verify the confirmation sequence and ownership, but it cannot see a conversation in an external client.

1. **Preview.** The server revalidates the cart and records its version, profile version, items, constraints, address, price, fee and ETA. It issues a single-use `confirmation_id` valid for ten minutes. A new preview supersedes the old one.
2. **Approve.** Placement locks the user's cart and owned preview. The server rejects missing, foreign, expired, used or stale confirmations and compares a fresh calculation with the snapshot.
3. **Check the amount.** If the total exceeds the profile budget, the client must obtain consent and pass `confirm_budget_override: true`. Above ₹2,000, placement also returns `HIGH_VALUE_CONFIRMATION_REQUIRED` with a `challenge_id`. Show the amount again. After the second approval, send the original confirmation ID, challenge ID, `confirm_high_value: true` and any required budget override.
4. **Commit.** One database transaction consumes the preview, saves the order and its lines, and clears the cart. A reused confirmation returns `CONFIRMATION_ALREADY_USED`. If the response is interrupted, check order history before requesting another checkout.

### Worked example for a high-value cart

For a ₹2,100 cart with a ₹2,500 profile budget, the user is within budget but still crosses the ₹2,000 threshold. Assume there is no lower hard spending limit.

| Step | Client action | Server response |
| --- | --- | --- |
| Review | Call `preview_order` and display ₹2,100 with the address and ETA. | A time-limited confirmation ID. |
| First approval | After the user agrees, send `place_order` with that ID. | A challenge ID. The cart remains intact and no order exists yet. |
| Second approval | Display ₹2,100 again. After explicit approval, submit both IDs with `confirm_high_value: true`. | One order and an empty cart if all checks still pass. |
| Duplicate submission | The same placement request arrives again. | `CONFIRMATION_ALREADY_USED`. The original order remains the only one. |

![Checkout branches for edits, expiry and high-value approval](docs/diagrams/checkout.png)

[Open full-size diagram](docs/diagrams/checkout.png) · [Mermaid source](docs/diagrams/checkout.mmd)

## Order tracking and invoices

The [simulator](apps/api/src/services/simulator.ts) computes the stage from elapsed time since placement. No in-memory timer needs to survive a server restart. The accelerated timeline is independent of the customer-facing ETA.

| Elapsed time | Stage | Cancellation |
| --- | --- | --- |
| 0–14 s | `PLACED` | Full simulated refund |
| 15–44 s | `ACCEPTED` | Full simulated refund |
| 45–89 s | `PREPARING` | Closed |
| 90–149 s | `OUT_FOR_DELIVERY` | Closed |
| 150 s onward | `DELIVERED` | Closed |

Genie opens an EventSource to [`/api/tracking`](apps/web/src/app/api/tracking/route.ts). Next.js forwards the authenticated request to `GET /api/orders/:orderId/stream`. The API sends the initial state, checks for changes each second and closes the stream on delivery, cancellation or session expiry. External clients can call `track_order` instead.

`GET /api/orders` returns only the current user's orders. **My orders → View invoice** shows the saved address, line items, fees, total and any cancellation refund.

![Server-sent order updates from placement through delivery or cancellation](docs/diagrams/tracking.png)

[Open full-size diagram](docs/diagrams/tracking.png) · [Mermaid source](docs/diagrams/tracking.mmd)

## Deployment and recovery

| Environment | Entry point | Data and configuration |
| --- | --- | --- |
| Web app | [Genie on Vercel](https://twiggy-genie-omega-eight.vercel.app/) | Next.js root `apps/web`. `API_ORIGIN` points to the public API. Gemini credentials stay on the server. |
| Public API | [Render readiness](https://twiggy-genie-api-1wpe.onrender.com/ready) | Dedicated Neon database. `TWIGGY_ENABLE_EVAL=false`. Token creation for grading returns 404. |
| Grading API | [Sandbox readiness](https://twiggy-genie-eval.onrender.com/ready) | Separate Render service and Neon database. `TWIGGY_ENABLE_EVAL=true`. Direct MCP calls require no model key. |

Both Render services use the same backend code and separately seeded catalogues. Sessions, carts and orders stay within their respective databases. The web app never needs a database password.

### Cold starts

> [!IMPORTANT]
> After inactivity, allow about one minute for the requested Render service to start. [Genie](https://twiggy-genie-omega-eight.vercel.app/) wakes the public API. Graders should [check sandbox readiness](https://twiggy-genie-eval.onrender.com/ready) independently before creating a test user.

| Probe | What a successful response proves |
| --- | --- |
| `GET /health` | Express is responding. This check makes no database query. |
| `GET /ready` | The database responds and contains 120 restaurants, six distinct cities and 3,000 dishes. A failed database check returns HTTP 503. |
| `GET /api/genie` on Vercel | The web server can reach its configured public backend and verify readiness. |

A 502 during startup can occur before Express receives the request. The [sandbox example](README.md#wait-for-the-sandbox) retries the read-only readiness probe. Direct MCP clients bypass the browser retry logic, so their own timeout and retry settings matter.

### How the website reconnects

The browser sends an anonymous `/health` request while polling `GET /api/genie` on Vercel. Vercel checks the API's `/ready` response against the expected catalogue status. If startup is slow, the browser also requests `/ready` at 5, 35 and 75 seconds. After 15 seconds it opens the public readiness page in a temporary sandboxed frame so Render can handle a document request.

Only a successful Vercel readiness response starts the session request. Polling stops after two minutes and offers a manual retry. It never repeats cart edits or order placement. [Server diagnostics](apps/web/src/lib/readiness.ts) report upstream status, routing, elapsed time and failure category without logging response bodies.

### Local release verification

[The release script](scripts/release-check.mjs) runs compiled services on temporary ports with local PostgreSQL. It checks readiness, guest browsing, blocked guest checkout and logout without spending model quota.

To reproduce this check, stop the development servers, run `npm run build` and then run `npm run qa:release`.

![Local release check using the compiled API and web app](docs/diagrams/release.png)

[Open full-size diagram](docs/diagrams/release.png) · [Mermaid source](docs/diagrams/release.mmd)

## Evaluation method

The project uses three complementary checks. The sample suite measures performance on the supplied tasks. The conversation suite probes follow-ups and paraphrases. Integration tests call the backend directly to exercise rules even when the model chooses a different action.

The [sample runner](evals/run.mjs) creates a fresh local account for each of 40 supplied cases. It sends the message through the chat route, follows up on pending choices and compares the resulting cart, catalogue and order history with the expected outcome. The runner stops before final approval. The [MCP integration suite](apps/api/tests/mcp.test.ts) separately exercises placement, cancellation, isolation and confirmation replay.

The [full report](evals/REPORT.md) measures tool calls and latency per case. Latency excludes account setup, verification and deliberate pacing. The text cost estimate uses reported model tokens. Calls without usage data and free-tier credits are excluded. The [conversation report](evals/CONVERSATIONS.md) counts a scenario as successful only when every turn passes.

**Follow-up tests.** After the recorded full run, sample IDs 2, 13, 18, 35 and 39 passed a targeted retest. A separate retest of conversation scenarios 6, 7, 8 and 10 passed 10 of 12 turns. A Hinglish search and a cheaper replacement failed. Later local regression tests cover the replacement change. These subsets do not change the [published benchmark](README.md#evaluation-results).

![Evaluation runner sending chat requests and checking outcomes](docs/diagrams/eval.png)

[Open full-size diagram](docs/diagrams/eval.png) · [Mermaid source](docs/diagrams/eval.mmd)
