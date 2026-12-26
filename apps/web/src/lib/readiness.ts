// Keep provider details in server logs. Never log response bodies or request headers.
export async function catalogueReady(origin: string): Promise<boolean> {
  const started = Date.now();
  const signal = AbortSignal.timeout(12_000);
  let response: Response | undefined;
  let reason = "network";
  try {
    response = await fetch(origin + "/ready", { cache: "no-store", signal });
    if (!response.ok) {
      reason = "http";
    } else if (response.headers.get("content-type")?.includes("text/html")) {
      reason = "html";
    } else {
      const data = await response.json();
      if (data?.status === "ready") return true;
      reason = "catalogue_not_ready";
    }
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
      reason = "timeout";
    } else if (error instanceof SyntaxError) {
      reason = "invalid_json";
    }
  }
  console.warn("Twiggy readiness check failed", {
    reason,
    status: response?.status ?? null,
    routing: response?.headers.get("x-render-routing") ?? null,
    elapsedMs: Date.now() - started,
  });
  return false;
}
