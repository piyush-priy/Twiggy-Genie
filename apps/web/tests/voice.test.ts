import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "../src/app/api/chat/route";

// Keep the voice tests offline. No API key, real recording or database is needed.
const stubs = vi.hoisted(() => ({
  model: vi.fn(),
  transcribe: vi.fn(),
  account: vi.fn(),
  catalogue: vi.fn(),
  close: vi.fn(),
}));
vi.mock("ai", () => ({
  generateObject: stubs.model,
  generateText: stubs.transcribe,
  APICallError: { isInstance: () => false },
}));
vi.mock("@ai-sdk/google", () => ({ google: () => "test" }));
vi.mock("@/lib/backend", async () => {
  const { z } = await import("zod");
  return {
    ApiError: class extends Error {},
    preferences: z.object({ max_total: z.number().optional() }),
    session: async () => "test-session",
    api: stubs.account,
    connect: async () => ({ close: stubs.close }),
    catalogue: stubs.catalogue,
  };
});

function voiceRequest(type = "audio/webm") {
  const form = new FormData();
  form.append(
    "context",
    JSON.stringify({ previous: ["Something vegetarian"], limits: { max_total: 300 } }),
  );
  form.append("audio", new Blob(["test audio"], { type }), "request");
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Length": "500" },
    body: form,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  stubs.catalogue.mockResolvedValue({ dishes: [] });
});

it("sends audio and history together, streams the transcript and preserves the tighter budget", async () => {
  stubs.model.mockResolvedValue({
    object: { transcript: "Dosa under 400", query: "dosa", cuisine: "", limits: { max_total: 400 } },
  });
  const response = await POST(voiceRequest());
  const [first] = (await response.text()).split("\n");
  expect(JSON.parse(first!)).toEqual({ transcript: "Dosa under 400" });
  expect(stubs.model).toHaveBeenCalledTimes(1);
  const [context, audio] = stubs.model.mock.calls[0]![0].messages[0].content;
  expect(JSON.parse(context.text).previous).toEqual(["Something vegetarian"]);
  expect(audio.mediaType).toBe("audio/webm");
  expect(new TextDecoder().decode(audio.data)).toBe("test audio");
  expect(stubs.catalogue).toHaveBeenCalledWith(
    expect.anything(),
    { max_total: 300 },
    "dosa",
    "",
    expect.objectContaining({ cheapest: false }),
  );
  expect(stubs.close).toHaveBeenCalledOnce();
});

it("does not search for a silent recording", async () => {
  stubs.model.mockResolvedValue({ object: { transcript: " " } });
  const result = await POST(voiceRequest());
  expect(await result.text()).toContain("try again");
  expect(stubs.catalogue).not.toHaveBeenCalled();
});

it("recovers a malformed structured voice response by transcribing before acting", async () => {
  stubs.model.mockRejectedValueOnce(new Error("invalid structured response"));
  stubs.model.mockResolvedValueOnce({
    object: { action: "search", query: "", cuisine: "", savoury: true, limits: { max_spice: 2 } },
  });
  stubs.transcribe.mockResolvedValueOnce({ text: "Show me something less spicy and savoury" });
  const response = await POST(voiceRequest());
  expect(await response.text()).toContain("Show me something less spicy and savoury");
  expect(stubs.transcribe).toHaveBeenCalledOnce();
  expect(stubs.catalogue).toHaveBeenCalledWith(
    expect.anything(),
    { max_total: 300, max_spice: 2 },
    "",
    "",
    expect.objectContaining({ savoury: true }),
  );
});

it("rejects unsupported uploads and invalid sessions before calling the model", async () => {
  expect((await POST(voiceRequest("text/plain"))).status).toBe(400);
  stubs.account.mockRejectedValue(new Error("expired"));
  await (await POST(voiceRequest())).text();
  expect(stubs.model).not.toHaveBeenCalled();
});
