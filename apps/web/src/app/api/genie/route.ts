import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  api,
  ApiError,
  catalogue,
  connect,
  cookieName,
  cookieSettings,
  origin,
  restaurantMenu,
  preferences,
} from "@/lib/backend";
import type { Cart, Order, Preview, Profile } from "@/lib/menu";
import { isApproval } from "@/lib/ordering";

const pending = "twiggy-preview";

// A sleeping host can return an HTML loading page, even for an API request.
export async function GET() {
  let ready = false;
  try {
    const response = await fetch(origin + "/ready", {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    ready = response.ok && (await response.json()).status === "ready";
  } catch {
    // No session or cart operations until the catalogue is available.
  }
  return NextResponse.json({ ready }, {
    status: ready ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}

const pendingSchema = z.object({
  chat: z.boolean(),
  review: z.string(),
  confirmation_id: z.string(),
  challenge_id: z.string().optional(),
  exceeds_budget: z.boolean(),
});

export async function POST(request: NextRequest) {
  if (
    request.headers.get("origin") &&
    new URL(request.headers.get("origin")!).host !== request.headers.get("host")
  ) {
    return NextResponse.json({ error: "ORIGIN_DENIED" }, { status: 403 });
  }
  const jar = await cookies();
  let token = jar.get(cookieName)?.value;
  let cartNotice: string | undefined;
  let tools: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const { action, input = {} } = await request.json();
    if (action === "start" && token) {
      try {
        await api("me", token);
      } catch (error) {
        if (!(error instanceof ApiError) || error.message !== "UNAUTHORIZED") throw error;
        token = undefined;
      }
    }
    if (action === "logout") {
      if (token) await api("auth/logout", token, {});
      jar.delete(cookieName);
      jar.delete(pending);
      return NextResponse.json({});
    }
    if (
      action === "login" ||
      action === "signup" ||
      action === "demo" ||
      (!token && action === "start")
    ) {
      const demo = action === "start" || action === "demo";
      const result = demo
        ? await api<{ token: string }>("auth/guest", undefined, {
            city: input.city ?? "Bengaluru",
            diet: input.diet ?? "veg",
            budget: input.budget ?? 500,
            allergens: input.allergens ?? [],
          })
        : await api<{ token: string }>("auth/" + action, undefined, input);
      if (!demo && token && /^twg_[\w-]{43}$/.test(token)) {
        const { outcome } = await api<{ outcome: string }>("auth/claim-cart", result.token, {
          guest_token: token,
        });
        if (outcome === "existing")
          cartNotice = "Your account already had a cart. We kept it and left out the guest items.";
        if (outcome === "incompatible")
          cartNotice = "Guest items didn’t match your account or delivery address. Please choose again.";
      }
      token = result.token;
      jar.set(cookieName, token, cookieSettings);
      jar.delete(pending);
    }
    if (!token) throw new ApiError("UNAUTHORIZED");
    if (action === "dismiss") {
      jar.delete(pending);
      return NextResponse.json({});
    }
    if (action === "orders") return NextResponse.json(await api<{ orders: Order[] }>("orders", token));
    if (action === "preview" || action === "approve") {
      const profile = await api<Profile>("me", token);
      if (profile.account_type !== "registered") {
        jar.delete(pending);
        return NextResponse.json({ error: "SIGN_IN_REQUIRED" }, { status: 403 });
      }
    }
    if (action === "profile") {
      await api("me", token, input, "PATCH");
      jar.delete(pending);
    }
    tools = await connect(token);
    const { call } = tools;
    if (["start", "profile", "login", "signup", "demo"].includes(action)) {
      const [profile, cart, selection, history] = await Promise.all([
        api<Profile>("me", token),
        call<Cart>("view_cart"),
        catalogue(tools),
        api<{ orders: Order[] }>("orders", token),
      ]);
      return NextResponse.json({ profile, cart, cartNotice, ...selection, ...history });
    }
    if (action === "menu") {
      const id = z
        .string()
        .regex(/^R\d{3}$/)
        .safeParse(input?.restaurant_id);
      const filters = preferences.default({}).safeParse(input?.limits);
      if (!id.success || !filters.success) throw new ApiError("INVALID_INPUT");
      const menu = await restaurantMenu(tools, id.data, filters.data);
      if (!menu.restaurant.is_open) {
        throw new ApiError("RESTAURANT_UNAVAILABLE");
      }
      return NextResponse.json(menu);
    }
    if (action === "edit") {
      const cart = await call<Cart>("add_to_cart", input);
      jar.delete(pending);
      return NextResponse.json({ cart });
    }
    if (action === "cart") return NextResponse.json({ cart: await call<Cart>("view_cart") });
    if (action === "preview") {
      const limits = preferences.safeParse(input.filters ?? {});
      if (!limits.success) throw new ApiError("INVALID_INPUT");
      const { confirmation_id, ...preview } = await call<Preview & { confirmation_id: string }>(
        "preview_order",
        { constraints: limits.data },
      );
      const review = crypto.randomUUID();
      jar.set(
        pending,
        JSON.stringify({
          review,
          confirmation_id,
          exceeds_budget: preview.exceeds_budget,
          chat: input.chat === true,
        }),
        { ...cookieSettings, maxAge: 600 },
      );
      return NextResponse.json({ preview: { ...preview, review } });
    }
    if (action === "approve") {
      const state = pendingSchema.safeParse(JSON.parse(jar.get(pending)?.value ?? "null"));
      if (
        !state.success ||
        (state.data.chat && (typeof input.answer !== "string" || !isApproval(input.answer))) ||
        input.review !== state.data.review ||
        input.second !== Boolean(state.data.challenge_id)
      )
        throw new ApiError("PREVIEW_STALE");
      const { confirmation_id, challenge_id, exceeds_budget } = state.data;
      const order = await call<{ status: string; challenge_id?: string; order_id?: string }>(
        "place_order",
        {
          confirmation_id,
          challenge_id,
          confirm_budget_override: exceeds_budget,
          confirm_high_value: Boolean(challenge_id),
        },
      );
      if (order.status === "HIGH_VALUE_CONFIRMATION_REQUIRED") {
        jar.set(pending, JSON.stringify({ ...state.data, challenge_id: order.challenge_id }), {
          ...cookieSettings,
          maxAge: 600,
        });
        return NextResponse.json({ second: true });
      }
      jar.delete(pending);
      return NextResponse.json({ order, cart: await call<Cart>("view_cart") });
    }
    if (action === "cancel") return NextResponse.json(await call("cancel_order", input));
    if (action === "track") return NextResponse.json(await call("track_order", input));
    throw new ApiError("INVALID_INPUT");
  } catch (error) {
    const code = error instanceof ApiError ? error.message : "UNAVAILABLE";
    if (code === "UNAUTHORIZED") jar.delete(cookieName);
    return NextResponse.json(
      { error: code, fields: error instanceof ApiError ? error.fields : [] },
      { status: 400 },
    );
  } finally {
    await tools?.close();
  }
}
