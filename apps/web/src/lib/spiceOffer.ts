import { createHmac, timingSafeEqual } from "node:crypto";
import type { addMeal } from "./meal";

type Offer = Extract<Awaited<ReturnType<typeof addMeal>>, { prompt: string }>;

// Keep the exact dish, quantity and restrictions bound to this session across requests.
function sign(session: string, payload: string) {
  return createHmac("sha256", session)
    .update("twiggy/spice-offer/v1:" + payload)
    .digest();
}

export function issueOffer(session: string, offer: Offer) {
  const payload = Buffer.from(JSON.stringify({ ...offer, expires: Date.now() + 300_000 })).toString(
    "base64url",
  );
  return payload + "." + sign(session, payload).toString("base64url");
}

export function readOffer(session: string, value: string) {
  const [payload, encoded, extra] = value.split(".");
  if (!payload || !encoded || extra !== undefined) return;
  const signature = Buffer.from(encoded, "base64url");
  const expected = sign(session, payload);
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return;
  const offer = JSON.parse(Buffer.from(payload, "base64url").toString()) as Offer & { expires: number };
  if (offer.expires > Date.now()) return offer;
}
