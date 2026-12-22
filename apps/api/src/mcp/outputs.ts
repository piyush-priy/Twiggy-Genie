import { z } from "zod";
import { city, orderStatus, vegType } from "../db/schema.js";
import { amount, constraints, spice } from "../services/commerce.js";

const restaurant = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string(),
  city: z.enum(city.enumValues),
  cuisine: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number(),
  is_open: z.boolean(),
  open_hours: z.string(),
  price_band: z.number().int().min(1).max(4),
}).strict();

export const searchOutput = z.object({
  restaurants: restaurant.extend({
    estimated_eta_minutes: amount,
    matching_dishes_count: amount,
  }).array(),
}).strict();

const dishId = z.string().regex(/^D\d{4}$/);
export const menuOutput = z.object({
  restaurant: restaurant.extend({ travel_minutes: amount }),
  dishes: z.array(z.object({
    id: dishId,
    name: z.string(),
    veg_type: z.enum(vegType.enumValues),
    jain_friendly: z.boolean(),
    spice_level: spice,
    allergens: z.string().array(),
    price: amount,
    prep_minutes: amount,
    eta_minutes: amount,
    rating: z.number(),
    is_safe_for_user: z.boolean(),
    safety_warnings: z.string().array(),
  }).strict()),
}).strict();

export const cartOutput = z.object({
  restaurant: restaurant.nullable(),
  items: z.array(z.object({
    dish_id: dishId,
    name: z.string(),
    quantity: z.number().int().positive(),
    unit_price: amount,
    line_total: amount,
  }).strict()),
  item_count: amount,
  subtotal: amount,
  delivery_fee: amount,
  total: amount,
  eta_minutes: amount.nullable(),
  exceeds_budget: z.boolean(),
  constraints,
  cart_version: amount,
}).strict();

const timestamp = z.string().datetime();
export const previewOutput = cartOutput.extend({
  restaurant,
  eta_minutes: amount,
  delivery_address: z.string(),
  confirmation_id: z.string(),
  expires_at: timestamp,
  requires_high_value_confirm: z.boolean(),
});

const placed = z.object({
  status: z.literal("PLACED"),
  total: amount,
  order_id: z.string(),
  eta_minutes: amount,
  placed_at: timestamp,
}).strict();
const pending = z.object({
  status: z.literal("HIGH_VALUE_CONFIRMATION_REQUIRED"),
  total: amount,
  confirmation_id: z.string(),
  challenge_id: z.string(),
  expires_at: timestamp,
}).strict();

// MCP discovery expects an object root. Validate each status separately before returning it.
export const placementOutput = placed.partial().merge(pending.partial()).extend({
  status: z.enum(["PLACED", "HIGH_VALUE_CONFIRMATION_REQUIRED"]),
  total: amount,
});
export const placementResult = z.discriminatedUnion("status", [placed, pending]);

const status = z.enum(orderStatus.enumValues);
export const trackingOutput = z.object({
  order_id: z.string(),
  restaurant_name: z.string(),
  status,
  eta_minutes: amount,
  placed_at: timestamp,
  timeline: z.array(z.object({ status, timestamp }).strict()),
}).strict();
export const cancellationOutput = z.object({
  order_id: z.string(),
  status: z.literal("CANCELLED"),
  refunded_amount: amount,
}).strict();
