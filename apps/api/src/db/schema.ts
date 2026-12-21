import { sql } from "drizzle-orm";
import {
  boolean, check, doublePrecision, foreignKey, index, integer, jsonb,
  pgEnum, pgTable, text, timestamp, unique, uuid,
} from "drizzle-orm/pg-core";

export const city = pgEnum("city", [
  "Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune",
]);
export const diet = pgEnum("diet", ["veg", "jain", "eggetarian", "nonveg"]);
export const vegType = pgEnum("veg_type", ["veg", "egg", "nonveg"]);
export const orderStatus = pgEnum("order_status", [
  "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED",
]);

const instant = () => timestamp({ withTimezone: true });
const id = () => uuid().primaryKey().defaultRandom();
const coordinates = () => ({
  lat: doublePrecision().notNull(),
  lng: doublePrecision().notNull(),
});
const delivery = () => ({
  city: city().notNull(),
  address: text().notNull(),
  ...coordinates(),
});
const allergens = () => text().array().notNull().default(sql`'{}'::text[]`);

export const users = pgTable("users", {
  id: id(),
  email: text().notNull().unique(),
  password_hash: text(),
  ...delivery(),
  diet: diet().notNull(),
  allergens: allergens(),
  budget: integer().notNull().default(500),
  profile_version: integer().notNull().default(0),
  created_at: instant().notNull().defaultNow(),
}, t => [check("valid_budget", sql`${t.budget} >= 0`)]);

const owner = () => uuid().notNull().references(() => users.id);

export const sessions = pgTable("sessions", {
  id: id(),
  user_id: owner(),
  token_hash: text().notNull().unique(),
  expires_at: instant().notNull(),
  revoked_at: instant(),
}, t => [index("sessions_user_idx").on(t.user_id)]);

export const restaurants = pgTable("restaurants", {
  id: text().primaryKey(),
  name: text().notNull(),
  city: city().notNull(),
  cuisine: text().notNull(),
  description: text().notNull(),
  ...coordinates(),
  rating: doublePrecision().notNull(),
  open_hours: text().notNull(),
  is_open: boolean().notNull(),
  price_band: integer().notNull(),
}, t => [
  index("restaurant_search_idx").on(t.city, t.cuisine, t.is_open),
  check("price_band_range", sql`${t.price_band} between 1 and 4`),
]);

const restaurantId = () => text().references(() => restaurants.id);
export const dishes = pgTable("dishes", {
  id: text().primaryKey(),
  restaurant_id: restaurantId().notNull(),
  name: text().notNull(),
  veg_type: vegType().notNull(),
  jain_friendly: boolean().notNull(),
  spice_level: integer().notNull(),
  allergens: allergens(),
  price: integer().notNull(),
  prep_minutes: integer().notNull(),
  rating: doublePrecision().notNull(),
}, t => [
  index("dish_search_idx").on(t.restaurant_id, t.veg_type, t.price),
  check("spice_range", sql`${t.spice_level} between 0 and 5`),
  check("dish_values", sql`${t.price} >= 0 and ${t.prep_minutes} >= 0`),
]);

const constraints = () => jsonb().notNull().default({});
export const carts = pgTable("carts", {
  id: id(),
  user_id: owner().unique(),
  restaurant_id: restaurantId(),
  constraints: constraints(),
  version: integer().notNull().default(0),
  updated_at: instant().notNull().defaultNow(),
}, t => [unique().on(t.id, t.user_id)]);

export const cartItems = pgTable("cart_items", {
  id: id(),
  cart_id: uuid().notNull().references(() => carts.id, { onDelete: "cascade" }),
  dish_id: text().notNull().references(() => dishes.id),
  quantity: integer().notNull(),
}, t => [
  unique().on(t.cart_id, t.dish_id),
  check("positive_cart_quantity", sql`${t.quantity} > 0`),
]);

const checkout = () => ({
  user_id: owner(),
  restaurant_id: restaurantId().notNull(),
  ...delivery(),
  subtotal: integer().notNull(),
  delivery_fee: integer().notNull(),
  total: integer().notNull(),
  eta_minutes: integer().notNull(),
});

export const orderPreviews = pgTable("order_previews", {
  confirmation_id: text().primaryKey(),
  ...checkout(),
  cart_id: uuid().notNull(),
  cart_version: integer().notNull(),
  profile_version: integer().notNull(),
  items_snapshot: jsonb().notNull(),
  constraints: constraints(),
  requires_high_value_confirm: boolean().notNull(),
  expires_at: instant().notNull(),
  used_at: instant(),
  invalidated_at: instant(),
  challenge_hash: text(),
  challenge_issued_at: instant(),
}, t => [
  foreignKey({ columns: [t.cart_id, t.user_id], foreignColumns: [carts.id, carts.user_id] }),
  unique().on(t.confirmation_id, t.user_id),
  index("previews_user_idx").on(t.user_id),
  check("preview_amount", sql`${t.total} = ${t.subtotal} + ${t.delivery_fee}`),
  check("high_value_threshold", sql`${t.requires_high_value_confirm} = (${t.total} > 2000)`),
]);

export const conversations = pgTable("conversations", {
  id: id(),
  user_id: owner(),
  messages: jsonb().notNull().default([]),
  constraints: constraints(),
  active_dish_id: text().references(() => dishes.id),
  pending_confirmation_id: text(),
  stage: text().notNull().default("IDLE"),
  last_turn_id: text(),
}, t => [
  index("conversation_user_idx").on(t.user_id),
  foreignKey({
    columns: [t.pending_confirmation_id, t.user_id],
    foreignColumns: [orderPreviews.confirmation_id, orderPreviews.user_id],
    name: "conversation_owned_preview_fk",
  }),
]);

export const orders = pgTable("orders", {
  id: text().primaryKey(),
  ...checkout(),
  confirmation_id: text().notNull().unique(),
  status: orderStatus().notNull().default("PLACED"),
  placed_at: instant().notNull().defaultNow(),
  updated_at: instant().notNull().defaultNow(),
  cancelled_at: instant(),
}, t => [
  index("order_history_idx").on(t.user_id, t.placed_at),
  check("order_amount", sql`${t.total} = ${t.subtotal} + ${t.delivery_fee}`),
  foreignKey({
    columns: [t.confirmation_id, t.user_id],
    foreignColumns: [orderPreviews.confirmation_id, orderPreviews.user_id],
    name: "order_owned_preview_fk",
  }),
]);

export const orderItems = pgTable("order_items", {
  id: id(),
  order_id: text().notNull().references(() => orders.id),
  dish_id: text().notNull().references(() => dishes.id),
  dish_name: text().notNull(),
  quantity: integer().notNull(),
  unit_price: integer().notNull(),
}, t => [
  unique().on(t.order_id, t.dish_id),
  check("order_line_values", sql`${t.quantity} > 0 and ${t.unit_price} >= 0`),
]);
