import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitForCatalogue } from "../src/lib/client";
import { catalogueReady } from "../src/lib/readiness";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("falls back to direct /ready but only starts when Vercel confirms readiness", async () => {
  const url = "https://example.invalid/health";
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ status: "ok" }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ status: "ready" }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ready: true }));
  vi.stubGlobal("fetch", fetch);
  const done = waitForCatalogue(new AbortController().signal, url);
  await vi.advanceTimersByTimeAsync(10000);
  await done;
  await vi.advanceTimersByTimeAsync(120000);
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    url, "/api/genie", "https://example.invalid/ready", "/api/genie", "/api/genie",
  ]);
  for (const index of [0, 2]) {
    expect(fetch.mock.calls[index][1]).toMatchObject({
      credentials: "omit", method: "GET", cache: "no-store", referrerPolicy: "no-referrer",
    });
  }
});

it("bounds wake-up attempts and stops them when the page closes", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const result = waitForCatalogue(controller.signal, "https://example.invalid/health");
  await vi.advanceTimersByTimeAsync(36_000);
  controller.abort();
  await vi.advanceTimersByTimeAsync(90_000);
  await result;
  expect(fetch.mock.calls.filter(([url]) => url === "https://example.invalid/ready")).toHaveLength(2);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
});

it("can still load if the browser blocks the direct request", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("blocked"))
    .mockResolvedValueOnce(Response.json({ ready: true }));
  vi.stubGlobal("fetch", fetch);
  await waitForCatalogue(new AbortController().signal, "https://example.invalid/health");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("distinguishes upstream failures without logging request URLs or response bodies", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response("private", { status: 502, headers: { "x-render-routing": "no-deploy" } }))
    .mockResolvedValueOnce(new Response("private", { headers: { "content-type": "text/html" } }))
    .mockRejectedValueOnce(new DOMException("private", "TimeoutError"))
    .mockRejectedValueOnce(new TypeError("private"))
    .mockResolvedValueOnce(new Response("private"))
    .mockResolvedValueOnce(Response.json({ status: "starting" }))
    .mockResolvedValueOnce(Response.json({ status: "ready" })));
  for (const reason of ["http", "html", "timeout", "network", "invalid_json", "catalogue_not_ready"]) {
    expect(await catalogueReady("https://private.invalid")).toBe(false);
    expect(warn).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ reason }));
  }
  expect(await catalogueReady("https://private.invalid")).toBe(true);
  expect(warn).toHaveBeenCalledTimes(6);
  expect(warn.mock.calls[0][1]).toMatchObject({ status: 502, routing: "no-deploy" });
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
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
