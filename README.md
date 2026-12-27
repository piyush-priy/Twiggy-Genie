<p align="center">
  <img src="apps/web/public/genie.webp" alt="Genie, Twiggy’s chef mascot" width="108">
</p>

# Twiggy Genie

> “Find a vegetarian dinner under ₹500, avoid peanuts, and show me what can arrive in 30 minutes.”

Twiggy Genie is a food ordering app for six Indian cities. Ask Genie in chat, browse a restaurant’s menu, or use your own assistant through the Model Context Protocol (MCP). Each route uses the same catalogue, cart rules and checkout checks.

**[Open the live app](https://twiggy-genie-omega-eight.vercel.app/)** · [Demo login](#demo-access) · [Test the MCP server](#connect-an-mcp-client) · [Run locally](#run-locally) · [Evaluation results](#evaluation-results) · [Architecture and diagrams](ARCHITECTURE.md)

> [!IMPORTANT]
> **Allow about one minute for the first request after inactivity.** The two APIs run on Render’s free tier and wake up independently. The website may appear before its restaurants load. Leave the tab open while Genie retries for up to two minutes.
>
> **Running automated tests?** Open [sandbox readiness](https://twiggy-genie-eval.onrender.com/ready) first. Wait for `{"status":"ready"}` before requesting a token. If you see **502 Bad Gateway** during startup, wait a few seconds and retry the readiness check. Opening Genie wakes only the [public API](https://twiggy-genie-api-1wpe.onrender.com/ready).

## Demo access

Choose **Sign in** on the [live website](https://twiggy-genie-omega-eight.vercel.app/) to try checkout without creating an account.

| Email | Password |
| --- | --- |
| `twiggy.reviewer@example.com` | `QWERTY123@` |

This public demo account shares its profile, cart and order history with other visitors. Use fictional details only. Orders are simulated and no payment is collected.

<details>
<summary>Copy all submission links and demo credentials</summary>

```text
Twiggy Genie

Live app: https://twiggy-genie-omega-eight.vercel.app/
Demo email: twiggy.reviewer@example.com
Demo password: QWERTY123@
Choose Sign in. This shared account uses simulated orders. Use fictional details only.

Startup: After inactivity, allow about one minute for the free Render server to wake up.
Leave the website open while it retries for up to two minutes.
Public API readiness: https://twiggy-genie-api-1wpe.onrender.com/ready

GitHub: https://github.com/piyush-priy/Twiggy-Genie
Architecture: https://github.com/piyush-priy/Twiggy-Genie/blob/main/ARCHITECTURE.md
Evaluation report: https://github.com/piyush-priy/Twiggy-Genie/blob/main/evals/REPORT.md
Conversation tests: https://github.com/piyush-priy/Twiggy-Genie/blob/main/evals/CONVERSATIONS.md

Automated MCP testing (Streamable HTTP)
The sandbox wakes separately. Retry GET /ready if startup returns 502.
Wait for {"status":"ready"} before requesting a token.
Readiness: https://twiggy-genie-eval.onrender.com/ready
Token: POST https://twiggy-genie-eval.onrender.com/api/eval/token
JSON body: {"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
MCP endpoint: https://twiggy-genie-eval.onrender.com/mcp
Authorization: Bearer <token returned by the token endpoint>
```

</details>

## What you can try

| Feature | How it works |
| --- | --- |
| Restaurant discovery | Browse 120 restaurants and 3,000 dishes in Bengaluru, Chennai, Delhi, Hyderabad, Mumbai and Pune. Compare prices, ratings and delivery estimates. |
| Conversational ordering | Type or send a voice request. Follow up by dish, quantity, restaurant or the position of a result. Expand **View activity** to inspect the tools Genie used. |
| Dietary preferences | Save a vegetarian, Jain, eggetarian or non-vegetarian profile. The server checks the profile and allergen exclusions when you edit the cart and again at checkout. |
| Checkout | Review the address, itemized bill and ETA. A saved budget can trigger an approval request. An explicit spending limit blocks edits that would exceed it. Orders above ₹2,000 need a second confirmation. |
| Order history | Follow live status updates, cancel before preparation begins or revisit the invoice after delivery. |

## Try an order

Guests can browse and build a cart. Checkout requires sign-in. For a short walkthrough, select Bengaluru, start with an empty cart and send these messages in one chat.

| You say | What to look for |
| --- | --- |
| “Show me vegetarian dosa options under ₹500. No peanuts.” | Compare the matching dishes, prices and ETAs. |
| “Add the first one.” | The cart shows the selected dish, restaurant and delivery fee. |
| “Make it two.” | Genie checks the new total against ₹500. If the pair costs too much, the original cart stays intact. |
| “Review my order.” | After sign-in, check the quantities, address, delivery estimate and final price. Type **yes** to confirm or **no** to keep shopping. |

After confirmation, watch the status in chat or open **My orders → View invoice**. The simulator reaches delivery in about 2½ minutes. To try cancellation, act within the first 45 seconds, before the restaurant starts preparing the order.

Allergen filtering relies on catalogue labels and cannot account for kitchen cross-contact.

## Connect an MCP client

The **grading sandbox** runs the same commerce code as the public API with a separate database. Evaluators can create disposable profiles without signing up. Sandbox tokens work only there. You can exercise all eight tools directly without a Gemini key.

| Connection | Value |
| --- | --- |
| Grading API base URL | `https://twiggy-genie-eval.onrender.com` |
| Test token | `POST /api/eval/token` |
| MCP endpoint | `https://twiggy-genie-eval.onrender.com/mcp` |
| Transport | Streamable HTTP |
| Authorization | `Authorization: Bearer <token>` |

### Wait for the sandbox

For scripted runs, check `GET /ready` before requesting a token. The API checks the database and catalogue on this route. The base URL has no homepage.

```bash
curl --fail --silent --show-error --retry 12 --retry-delay 5 --retry-max-time 120 \
  --max-time 15 https://twiggy-genie-eval.onrender.com/ready
```

Continue only after the readiness check succeeds. If a checkout response is interrupted, check order history before starting a new checkout.

### Create a test user

```bash
curl --fail-with-body https://twiggy-genie-eval.onrender.com/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response is `{"token":"<token>"}`. Each request creates a fresh user. Reuse the same token for the entire session and keep it private. Supported diets are `veg`, `jain`, `eggetarian` and `nonveg`.

<details>
<summary>PowerShell example with MCP Inspector</summary>

Run this in one terminal with Node.js and npm installed. This example creates a fresh user, lists the tools and reads the empty cart.

```powershell
$base = 'https://twiggy-genie-eval.onrender.com'
$profile = @{ diet='veg'; allergens=@('peanut'); city='Bengaluru'; budget=500 } | ConvertTo-Json
$session = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body $profile
$auth = "Authorization: Bearer $($session.token)"

npx --yes @modelcontextprotocol/inspector@2.13.0 --cli "$base/mcp" --transport http --header $auth --method tools/list
npx --yes @modelcontextprotocol/inspector@2.13.0 --cli "$base/mcp" --transport http --header $auth --method tools/call --tool-name view_cart
```

</details>

### Tool sequence

| Stage | Tools |
| --- | --- |
| Discover | `search_restaurants`, `get_menu` |
| Edit | `add_to_cart`, `view_cart` |
| Confirm | `preview_order`, `place_order` |
| Follow up | `track_order`, `cancel_order` |

Show the preview and obtain explicit approval before passing its `confirmation_id` to `place_order`. Orders above ₹2,000 require another approval. See the [tool arguments and checkout rules](ARCHITECTURE.md#mcp-contract) for a complete example.

## Run locally

Use Node.js 20.9 or later, npm and an empty PostgreSQL database. The [dataset](data/README.md) is included in the repository.

1. Run `npm ci` from the repository root.
2. Copy [.env.example](.env.example) to `.env`. Set `DATABASE_URL` to your local database connection string and `GOOGLE_GENERATIVE_AI_API_KEY` for natural-language and voice requests. `GENIE_MODEL` selects the Gemini model.
3. Run `npm run db:prepare` to apply migrations, import the catalogue and verify the data.
4. Run `npm run dev`. Open [Genie](http://localhost:3000) and check [API readiness](http://localhost:4000/ready).

For local MCP testing, enable `TWIGGY_ENABLE_EVAL=true` only with a separate test database. Restart the API and substitute `http://localhost:4000` for the grading base URL. Leave evaluation access disabled on the public app.

## Evaluation results

The latest complete [sample run](evals/REPORT.md) used `gemini-3.5-flash-lite` on 23 December 2026. The runner sent all 40 supplied cases through Genie's chat API and stopped before final order approval.

| Task success | Detected constraint violations | Mean tool calls | Mean latency | Estimated text cost, full run |
| --- | --- | --- | --- | --- |
| **29/40 (72.5%)** | 0 | 2.45 | 2.765 s | $0.012132 |

**34/40 cases (85%) passed at least once across two runs.** The [targeted retest](evals/REPORT.md#targeted-retest) passed all five selected failures, covering four processing errors and one missed preview. The six cases without an eligible catalogue match were not rerun. A new full run is needed to measure single-run performance after those changes.

The [additional conversation suite](evals/CONVERSATIONS.md) passed **8 of 12 scenarios** and **17 of 26 turns**. See the [evaluation method](ARCHITECTURE.md#evaluation-method) for follow-up results.

### Reproduce the results

With the local app running, use a second terminal and a seeded test database. Live evaluations create test accounts and consume model quota. Run the report command even if the evaluation exits with failed cases.

```sh
npm run eval
npm run eval:report
npm run eval:conversations
```

For automated checks, run `npm run typecheck` and `npm test`.

## Technology and source code

The Next.js frontend runs on Vercel. Two instances of the Express backend run on Render, each with its own Neon PostgreSQL database. Gemini interprets messages in the web app. The backend validates every proposed change.

[Architecture and diagrams](ARCHITECTURE.md) · [Commerce API and MCP server](apps/api/src) · [Web app](apps/web/src) · [Evaluation scripts](evals)
