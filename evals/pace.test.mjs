import { afterEach, beforeEach, expect, it, vi } from "vitest";

const pause = vi.hoisted(() => vi.fn());
vi.mock("node:timers/promises", () => ({ setTimeout: pause }));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  pause.mockReset().mockImplementation(async (ms) => vi.advanceTimersByTime(ms));
});
afterEach(() => vi.useRealTimers());

const limited = { kind: "error", reason: "rate_limit" };

it("spaces subsequent turns and accounts for the pause separately", async () => {
  const { pacedChat } = await import("./pace.mjs");
  const send = async () => [{ kind: "suggestions" }];
  await pacedChat(send);
  vi.advanceTimersByTime(2400);
  const second = await pacedChat(send);
  expect(second.waited).toBe(10600);
  expect(second.retries).toEqual([]);
});

it("waits a minute plus a buffer and retries a pre-tool rate limit only once", async () => {
  const { pacedChat } = await import("./pace.mjs");
  const send = vi.fn().mockResolvedValue([limited]);
  const result = await pacedChat(send);
  expect(send).toHaveBeenCalledTimes(2);
  expect(result.waited).toBe(65000);
  expect(result.retries).toEqual(["rate_limit"]);
  expect(result.events).toEqual([limited]);
});

it.each([
  { trace: { name: "add_to_cart" } },
  { cart: { item_count: 1 } },
  { checkout: true },
  { usage: { outputTokens: 3 } },
])("never replays a turn after %j", async (event) => {
  const { pacedChat } = await import("./pace.mjs");
  const send = vi.fn().mockResolvedValue([event, limited]);
  await pacedChat(send);
  expect(send).toHaveBeenCalledOnce();
});

it("does not treat a generic service error as a rate limit", async () => {
  const { pacedChat } = await import("./pace.mjs");
  const send = vi.fn().mockResolvedValue([{ kind: "error", reason: "processing" }]);
  await pacedChat(send);
  expect(send).toHaveBeenCalledOnce();
});
