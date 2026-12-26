import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { config } from "dotenv";

// Local rehearsal only. Keep hosted databases and the grading token route out of this run.
config({ quiet: true });
const host = "127.0.0.1";
const db = new URL(process.env.DATABASE_URL);
assert(["localhost", host, "[::1]"].includes(db.hostname), "Use local PostgreSQL for the release check");
const webDirectory = process.argv.includes("--staged") ? "dist/preview/apps/web" : "apps/web";
await access(webDirectory + "/.next/BUILD_ID");
await access("apps/api/dist/index.js");
const children = [];
async function port() {
  const socket = createServer().listen(0, host);
  await once(socket, "listening");
  const address = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return address.port;
}
const apiPort = await port();
let webPort = await port();
while (webPort === apiPort) webPort = await port();
const api = "http://" + host + ":" + apiPort;
const web = "http://" + host + ":" + webPort;
function start(args, portNumber) {
  const child = spawn(process.execPath, args, {
    windowsHide: true,
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(portNumber),
      NEXT_TELEMETRY_DISABLED: "1",
      TWIGGY_ENABLE_EVAL: "false",
      API_ORIGIN: api,
      APP_ORIGIN: web,
      GOOGLE_GENERATIVE_AI_API_KEY: "",
    },
  });
  children.push(child);
  return child;
}
async function ready(child, url) {
  for (let n = 0; n < 50; n++) {
    if (child.exitCode !== null) throw Error("Server exited before startup");
    const response = await fetch(url, { signal: AbortSignal.timeout(2500) }).catch(() => null);
    if (response) {
      await response.body?.cancel();
      assert.equal(response.status, 200, "Unexpected response from " + url);
      return;
    }
    await wait(300);
  }
  throw Error("Server did not start at " + url);
}
async function post(url, body, status, cookie = "") {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, status, "Unexpected HTTP status for " + url);
  return response;
}
try {
  const backend = start(["apps/api/dist/index.js"], apiPort);
  await ready(backend, api + "/health");
  await ready(backend, api + "/ready");
  const profile = { city: "Bengaluru", diet: "veg", allergens: [], budget: 500 };
  await post(api + "/api/eval/token", profile, 404);
  await post(api + "/mcp", {}, 401);
  console.log("PASS • API ready, public evaluation disabled, MCP requires login");
  const frontend = start(
    ["node_modules/next/dist/bin/next", "start", webDirectory, "-H", host, "-p", String(webPort)],
    webPort,
  );
  await ready(frontend, web);
  const url = web + "/api/genie";
  const readiness = await fetch(url);
  assert.equal(readiness.status, 200);
  assert.equal((await readiness.json()).ready, true);
  const response = await post(url, { action: "start", input: profile }, 200);
  const cookie = response.headers.getSetCookie().find((c) => c.startsWith("twiggy-session="));
  assert(
    cookie && /;\s*Secure/i.test(cookie) && /;\s*HttpOnly/i.test(cookie),
    "Missing protected session cookie",
  );
  const session = cookie.split(";")[0];
  const data = await response.json();
  assert.equal(data.profile.account_type, "guest");
  assert(data.dishes.length && data.restaurants.length);
  assert.equal(data.cart.item_count, 0);
  const menu = await (
    await post(url, { action: "menu", input: { restaurant_id: "R007" } }, 200, session)
  ).json();
  assert(menu.dishes.length && !("description" in menu.restaurant));
  const denied = await post(url, { action: "preview" }, 403, session);
  assert.equal((await denied.json()).error, "SIGN_IN_REQUIRED");
  await post(url, { action: "logout" }, 200, session);
  console.log("PASS • production Genie, guest session, live menu via MCP, checkout blocked and logout");
} finally {
  for (const child of children.reverse()) if (child.exitCode === null) child.kill();
}
