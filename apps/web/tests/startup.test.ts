import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitForCatalogue } from "../src/lib/client";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("recovers from a sleeping host using only read-only checks", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response("loading", { status: 502 }))
    .mockResolvedValueOnce(new Response("<html>Starting</html>"))
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(Response.json({ ready: true }));
  vi.stubGlobal("fetch", fetch);
  const result = waitForCatalogue(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(15_000);
  await result;
  expect(fetch).toHaveBeenCalledTimes(4);
  for (const [url, options] of fetch.mock.calls) {
    expect(url).toBe("/api/genie");
    expect(options.method ?? "GET").toBe("GET");
    expect(options.cache).toBe("no-store");
  }
});

it("stops after two minutes and allows a manual retry", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const check = expect(waitForCatalogue(new AbortController().signal))
    .rejects.toMatchObject({ code: "START_TIMEOUT" });
  await vi.advanceTimersByTimeAsync(120_000);
  await check;
  expect(fetch).toHaveBeenCalledTimes(24);
  fetch.mockResolvedValueOnce(Response.json({ ready: true }));
  await waitForCatalogue(new AbortController().signal);
});

it("stops checking when the page closes", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const result = waitForCatalogue(controller.signal);
  await vi.advanceTimersByTimeAsync(1000);
  controller.abort();
  await vi.advanceTimersByTimeAsync(5000);
  await result;
  expect(fetch).toHaveBeenCalledTimes(1);
});
