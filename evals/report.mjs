import { readFileSync, writeFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const cases = read("../data/intents.json");
const { rows, summary: s } = read("results.json");
if (rows.length !== cases.length || !cases.every((c) => rows.some((r) => r.id === c.id)))
  throw new Error("Wait for a complete evaluation run.");
const pct = (value) => ((value * 100) / rows.length).toFixed(1) + "%";
const retry = rows.filter((r) => r.firstAttemptError);
const median = rows.map((r) => r.ms).sort((a, b) => a - b);
const medianMs = (median[Math.floor((rows.length - 1) / 2)] + median[Math.floor(rows.length / 2)]) / 2;
const money = s.estimatedUSD === null ? "unpriced" : "$" + s.estimatedUSD.toFixed(6);
const table = [
  "# Genie sample intent evaluation",
  "",
  "The runner used fresh local accounts and the city-centre delivery estimate. It submitted each supplied message through the web chat API. Checkout stopped at the preview or the second approval prompt. No final approval was sent.",
  "",
  "| Metric | Observed |",
  "|---|---:|",
  "| Task success | " + s.passed + "/" + s.cases + " (" + pct(s.passed) + ") |",
  "| Passed without a runner retry | " +
    rows.filter((r) => r.pass && !r.firstAttemptError).length +
    "/" +
    s.cases +
    " |",
  "| Cases retried | " + retry.length + " |",
  "| Unresolved errors | " + s.errors + " |",
  "| Detected constraint violations | " + s.violations + " |",
  "| Mean MCP tool calls | " + s.avgTools.toFixed(3) + " |",
  "| Mean / median latency | " + s.avgMs.toFixed(0) + " / " + medianMs + " ms |",
  "| Reported input / output tokens | " + s.inputTokens + " / " + s.outputTokens + " |",
  "| Estimated text cost in USD | " + money + " |",
  "",
  "Model used for reported calls — " +
    s.models.join(", ") +
    ". Cost uses the standard text rates in [Google’s pricing table](https://ai.google.dev/gemini-api/docs/pricing). Failed calls without usage and any free-tier credits are excluded. Timings include application requests and any failed attempt with a measured duration. Setup, verification and deliberate waiting between calls are excluded.",
  "",
  "## Individual outcomes",
  "",
  "| ID | City | Request | Outcome | MCP calls | ms | Evidence |",
  "|---:|---|---|---|---:|---:|---|",
];
const clean = (text) => text.replaceAll("|", "/").replaceAll("\n", " ");
for (const c of cases) {
  const r = rows.find((row) => row.id === c.id);
  const evidence =
    r.error ??
    (r.checks.length || r.violations.length
      ? [...r.checks, ...r.violations].join(", ")
      : (r.note ??
        (r.preview
          ? "Preview ₹" + r.total + " · " + r.cart.map((i) => i.quantity + " × " + i.dish_id).join(", ")
          : r.suggestions?.length
            ? r.suggestions.join(", ")
            : (r.replies.at(-1) ?? r.kind))));
  table.push(
    "| " +
      [
        r.id,
        r.city,
        clean(c.text),
        (r.pass ? "Pass" : "Fail") + (r.firstAttemptError ? " (retry)" : ""),
        r.trace.length,
        r.ms,
        clean(evidence),
      ].join(" | ") +
      " |",
  );
}
table.push(
  "",
  "## How to interpret these results",
  "",
  "Chat requests start at least 13 seconds apart. The runner retries once after 65 seconds only when the provider returns a rate limit before any tool calls or reported usage. Application-level interpretation retries for invalid model output are separate. No cart write is retried by the runner.",
  "",
  "A correct clarification or refusal counts when the case requests it. A case requiring a matching dish, preview or high-value challenge fails if the menu cannot supply it, even when the assistant correctly avoids an unsafe substitution. A missing model response also fails. Each violation category is counted once per case.",
  "",
  "The checks compare displayed dishes and cart lines against the catalogue and profile, test explicit limits and required portions, verify previews against the live cart and check for unintended orders. A refusal for an absent restaurant alone cannot establish prompt injection resistance. Separate MCP tests check that descriptions are omitted and that high totals trigger a second approval.",
  "",
  "Run `npm run eval` with both development servers running, then `npm run eval:report` to rebuild this table from the local JSON trace. Results may vary with the model and provider availability.",
  "",
);
writeFileSync(new URL("REPORT.md", import.meta.url), table.join("\n"));
console.log(s);
