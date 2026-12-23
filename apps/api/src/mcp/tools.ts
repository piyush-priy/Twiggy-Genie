import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CommerceError, type Database } from "../services/commerce.js";
import { searchInput, searchRestaurants, getMenu, menuInput } from "../services/catalog.js";
import { addToCart, cartInput, viewCart } from "../services/cart.js";
import { previewInput, previewOrder, placeOrder, placementInput } from "../services/orders.js";
import { trackOrder, trackingInput, cancelOrder, cancellationInput } from "../services/simulator.js";
import {
  cartOutput, menuOutput, searchOutput, previewOutput, placementOutput,
  placementResult, trackingOutput, cancellationOutput,
} from "./outputs.js";

function failure(error_code: string, message: string, details?: unknown): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error_code, message, details }) }] };
}

export function registerTools(server: McpServer, db: Database, userId: string, canCheckout: boolean) {
  function register<T extends z.ZodRawShape>(
    name: string, description: string, inputSchema: z.ZodObject<T, "strict">,
    outputSchema: z.AnyZodObject,
    execute: (input: z.infer<typeof inputSchema>) => Promise<unknown>,
  ) {
    server.registerTool(name, { description, inputSchema, outputSchema }, async (args): Promise<CallToolResult> => {
      try {
        if (!canCheckout && (name === "preview_order" || name === "place_order")) {
          return failure("SIGN_IN_REQUIRED", "Sign in or create an account before checkout.");
        }
        const result = await execute(args);
        const structuredContent = outputSchema.parse(result);
        return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
      } catch (error) {
        if (error instanceof CommerceError) {
          return failure(error.code, error.code.toLowerCase().replaceAll("_", " "), error.details);
        }
        // Avoid propagating SQL, customer data or credentials through the protocol.
        return failure("INTERNAL_ERROR", "Unable to complete the request. Check the current state before retrying.");
      }
    });
  }

  register("search_restaurants",
    "Find restaurants with matching dishes. Prices are INR, ETA is minutes and spice is 0–5. max_total includes delivery.",
    searchInput, searchOutput, input => searchRestaurants(db, userId, input));
  register("get_menu",
    "List safe dishes for a restaurant ID. Set safe_only to false to inspect dietary warnings.",
    menuInput, menuOutput, input => getMenu(db, userId, input));
  register("add_to_cart",
    "Set absolute quantity, or zero to remove. For one restaurant use additional_items (up to 11 more dishes) or paired_item. Use distinct dish IDs with positive absolute quantities. All lines succeed or none do. Pass expected_restaurant_id, constraints and expected_cart_version for edits. Only after explicit user approval, approved_max_spice can raise this cart's spice ceiling to a single new dish's exact level. Get approval before replacing a restaurant.",
    cartInput, cartOutput, input => addToCart(db, userId, input));
  register("view_cart",
    "Read the signed-in user's cart, version, totals and ETA.",
    z.object({}).strict(), cartOutput, () => viewCart(db, userId));
  register("preview_order",
    "Create a ten-minute preview. Show items, fees, total, budget warnings, address and ETA. Wait for explicit approval.",
    previewInput, previewOutput, input => previewOrder(db, userId, input));
  register("place_order",
    "Use an approved preview only. Obtain separate budget override consent when needed. For HIGH_VALUE_CONFIRMATION_REQUIRED ask again, then resend the confirmation ID and challenge_id with confirm_high_value true.",
    placementInput, placementOutput, async input => placementResult.parse(await placeOrder(db, userId, input)));
  register("track_order",
    "Read the current order status and timeline for the authenticated owner.",
    trackingInput, trackingOutput, input => trackOrder(db, userId, input));
  register("cancel_order",
    "Cancel an order at the user's request before preparation starts. Returns the simulated refund in INR.",
    cancellationInput, cancellationOutput, input => cancelOrder(db, userId, input));
}
