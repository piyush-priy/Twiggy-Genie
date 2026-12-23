import { setTimeout as pause } from "node:timers/promises";

// One scheduler per sequential evaluation process, including follow-up messages.
let next = 0;
export async function pacedChat(send) {
  let waited = 0;
  const retries = [];
  for (;;) {
    const before = performance.now();
    await pause(Math.max(0, next - Date.now()));
    waited += performance.now() - before;
    next = Date.now() + 13000;
    const events = await send();
    const reply = events.at(-1);
    const limited = reply.reason === "rate_limit";
    if (limited) next = Date.now() + 65000;
    // Only retry a rejected interpretation before the first MCP call.
    if (retries.length || !limited || events.some((e) => e.trace || e.usage || e.cart || e.checkout))
      return { events, waited, retries };
    retries.push(reply.reason);
    console.log("Provider rate limit. Waiting 65 seconds before retrying interpretation.");
  }
}
