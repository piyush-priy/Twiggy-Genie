import {
  ArrowRight,
  Clock3,
  Leaf,
  Minus,
  Pencil,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Wallet,
  X,
} from "lucide-react";
import { AppIcon } from "./AppIcon";
import { type Cart, type Profile, diets, allergyLabels } from "@/lib/menu";
import { Photo } from "./Dishes";

type Props = {
  cart?: Cart;
  user?: Profile;
  busy: boolean;
  close: () => void;
  edit: () => void;
  change: (id: string, quantity: number) => void;
  review: () => void;
  visit: (id: string) => void;
};

export function CartPanel({ cart, user, busy, close, edit, change, review, visit }: Props) {
  const outsideCity = cart?.restaurant && cart.restaurant.city !== user?.city;
  const allergies = user?.allergens
    .map((key) => allergyLabels[key as keyof typeof allergyLabels] ?? key)
    .join(", ");
  return (
    <>
      <div className="cart-title">
        <AppIcon icon={ShoppingBag} size={22} />
        <h2>Your cart</h2>
        <span>{cart?.item_count ?? 0}</span>
        <button className="cart-close" onClick={close} aria-label="Close cart">
          <AppIcon icon={X} />
        </button>
      </div>
      {!cart?.item_count ? (
        <div className="empty">
          <img src="/bag.webp" alt="" />
          <h3>Your cart is empty</h3>
          <p>Add a dish to get started.</p>
        </div>
      ) : (
        <section className="filled">
          <h3>
            {cart.restaurant && (
              <button
                className="cart-restaurant"
                disabled={busy}
                onClick={() => visit(cart.restaurant!.id)}
                aria-label={"View cart restaurant menu at " + cart.restaurant.name}
              >
                {cart.restaurant.name} <AppIcon icon={ArrowRight} size={16} />
              </button>
            )}
          </h3>
          {outsideCity ? (
            <p className="warning">
              This cart is from {cart.restaurant?.city}. Choose a restaurant in {user?.city} to check
              out.
            </p>
          ) : (
            <div className="meta">
              <AppIcon icon={Clock3} size={15} />
              {cart.eta_minutes} min delivery
            </div>
          )}
          {cart.items.map((item) => (
            <div className="line" key={item.dish_id}>
              <Photo name={item.name} />
              <div>
                <strong>{item.name}</strong>
                <div className="counter">
                  <button
                    disabled={busy}
                    aria-label={"Remove one " + item.name}
                    onClick={() => change(item.dish_id, item.quantity - 1)}
                  >
                    <AppIcon icon={Minus} size={13} />
                  </button>
                  {item.quantity}
                  <button
                    disabled={busy || !!outsideCity}
                    aria-label={"Add one " + item.name}
                    onClick={() => change(item.dish_id, item.quantity + 1)}
                  >
                    <AppIcon icon={Plus} size={13} />
                  </button>
                </div>
              </div>
              <b>₹{item.line_total}</b>
            </div>
          ))}
          <div className="bill">
            <span>Subtotal</span>₹{cart.subtotal}
          </div>
          <div className="bill">
            <span>Delivery</span>
            {cart.delivery_fee ? "₹" + cart.delivery_fee : "Free"}
          </div>
          <div className="bill total">
            <span>Total</span>₹{cart.total}
          </div>
          {cart.exceeds_budget && <p className="warning">Above your usual ₹{user?.budget} budget</p>}
          <button className="primary" onClick={review} disabled={busy || !!outsideCity}>
            {user?.account_type === "registered" ? "Review order" : "Sign in to check out"}{" "}
            <AppIcon icon={ArrowRight} size={18} />
          </button>
        </section>
      )}
      <div className="preferences">
        <div>
          <h3>Food preferences</h3>
          <button aria-label="Edit preferences" onClick={edit}>
            <AppIcon icon={Pencil} size={15} />
          </button>
        </div>
        <button onClick={edit}>
          <AppIcon icon={Leaf} size={17} />
          Diet <b>{user ? diets[user.diet] : "…"}</b>
        </button>
        <button onClick={edit}>
          <AppIcon icon={ShieldCheck} size={17} />
          Allergies <b>{allergies || "None"}</b>
        </button>
        <button onClick={edit}>
          <AppIcon icon={Wallet} size={17} />
          Budget <b>₹{user?.budget ?? 500}</b>
        </button>
      </div>
    </>
  );
}
