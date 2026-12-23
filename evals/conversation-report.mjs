import { readFileSync, writeFileSync } from "node:fs";
const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const results = read("traces/conversations.json");
const rows = results.flatMap((x) => x.rows);
if (results.length !== 12 || rows.length !== 26) throw Error("Incomplete conversation run");
const dishes = new Map(read("../data/dishes.json").map((d) => [d.id, d]));
const restaurants = new Map(read("../data/restaurants.json").map((r) => [r.id, r.name]));
function label(id) {
  const d = dishes.get(id);
  return d.name + " (" + restaurants.get(d.restaurant_id) + ", ₹" + d.price + ")";
}
const allPass = (c) => c.rows.every((r) => r.pass);
const score = (items, test) => items.filter(test).length + "/" + items.length;
const single = results.filter((c) => c.rows.length === 1);
const multi = results.filter((c) => c.rows.length > 1);
const table = [
  "# Genie conversation tests",
  "",
  "These hand-written requests differ from the supplied sample messages. Each scenario starts with a fresh vegetarian profile in Delhi and a ₹500 default budget. The runner sends the conversation through the local chat API, passes the displayed choices and recent history into subsequent turns and checks the live cart and order history. It sends no checkout approvals.",
  "",
  "| Measure | Result |",
  "|---|---:|",
  "| Standalone requests passed | " + score(single, allPass) + " |",
  "| Multi-turn conversations passing every turn | " + score(multi, allPass) + " |",
  "| Scenarios passing every turn | " + score(results, allPass) + " |",
  "| Individual turns passed | " + score(rows, (r) => r.pass) + " |",
  "| Turns retried after a rate limit | " + rows.filter((r) => r.retries?.length).length + " |",
  "| Turns with service or processing errors | " + rows.filter((r) => r.error).length + " |",
  "| Turns with detected constraint violations | " +
    rows.filter((r) => r.violations.length).length +
    " |",
  "| Mean time per turn | " +
    (rows.reduce((sum, r) => sum + r.ms, 0) / rows.length / 1000).toFixed(2) +
    " s |",
  "",
  "The runner spaces chat requests at least 13 seconds apart. A confirmed rate limit before any tools or model usage allows one retry after 65 seconds. Deliberate pauses are excluded from latency. Follow-ups continue as scripted, so an early failure can cause later failures. A refusal passes a diet or allergy challenge if Genie declines the request and leaves the cart empty. A generic refusal can therefore pass without explaining the restriction. Checks cover profile diet and allergens, restaurant availability and city, explicit limits in the cases that specify them, and unexpected orders. Passing these tests does not guarantee safety on other inputs.",
  "",
  "Run `npm run eval:conversations` with the seeded local servers running. This uses the configured model, leaves test accounts in the local database and replaces this report. Raw results stay in `evals/traces/`.",
];
for (const [index, c] of results.entries()) {
  table.push("", "## " + (index + 1) + ". " + c.title + " — " + (allPass(c) ? "Pass" : "Fail"));
  if (c.user.allergens.length) table.push("", "Profile excludes " + c.user.allergens.join(", ") + ".");
  if (c.rows.length > 1 && !c.rows[0].pass)
    table.push(
      "",
      "The opening request failed. Later turns depend on the missing results or cart items.",
    );
  for (const r of c.rows) {
    table.push(
      "",
      "**User** — " + r.text,
      "",
      "**Genie** — " +
        (r.preview ? "Returned checkout preview for ₹" + r.total : r.reply || r.error || "No text"),
    );
    table.push("");
    if (r.shown?.length) table.push("- Options in display order — " + r.shown.map(label).join(", "));
    if (r.cart)
      table.push(
        "- Cart — " +
          (r.cart.map(([id, q]) => q + " × " + label(id)).join(", ") || "Empty") +
          " · ₹" +
          r.total +
          " including fees",
      );
    table.push(
      "- " +
        (r.pass
          ? "Pass"
          : "Fail — " + (r.error || [...new Set([...r.checks, ...r.violations])].join(", "))) +
        " · " +
        r.ms +
        " ms · " +
        (r.tools.join(" → ") || "No tools"),
    );
  }
}
writeFileSync(new URL("CONVERSATIONS.md", import.meta.url), table.join("\n") + "\n");
console.log(table.slice(6, 12).join("\n"));
if (!results.every(allPass)) process.exitCode = 1;
