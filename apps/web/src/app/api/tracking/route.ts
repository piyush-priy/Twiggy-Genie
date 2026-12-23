import { NextRequest } from "next/server";
import { origin, cookieName } from "@/lib/backend";

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  const token = req.cookies.get(cookieName)?.value;
  if (!token || !id || !/^ORD-[\w-]+$/.test(id)) return new Response(null, { status: 400 });
  const response = await fetch(origin + "/api/orders/" + id + "/stream", {
    headers: { Authorization: "Bearer " + token },
    signal: req.signal,
    cache: "no-store",
  });
  return new Response(response.body, {
    status: response.status,
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
  });
}
