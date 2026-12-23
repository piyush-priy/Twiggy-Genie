import { ArrowLeft, Printer } from "lucide-react";
import type { Order } from "@/lib/menu";

const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
export function Invoice({ order, back }: { order: Order; back: () => void }) {
  const cancelled = order.status === "CANCELLED";
  const address = order.delivery_address.toLowerCase().includes(order.city.toLowerCase())
    ? order.delivery_address
    : [order.delivery_address, order.city].join(", ");
  return (
    <section className="invoice">
      <button className="link" onClick={back}>
        <ArrowLeft size={16} />
        My orders
      </button>
      <div className="invoice-brand">Twiggy Genie</div>
      <h2>Order invoice</h2>
      <strong>{order.restaurant_name}</strong>
      <p>
        {new Date(order.placed_at).toLocaleString("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "Asia/Kolkata",
        })}{" "}
        IST · {order.status.replaceAll("_", " ")}
      </p>
      <p>Order ID {order.order_id}</p>
      <p>Delivery to {address}</p>
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Qty</th>
            <th>Price</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {order.items.map((item) => (
            <tr key={item.dish_id}>
              <td>{item.name}</td>
              <td>{item.quantity}</td>
              <td>{money.format(item.unit_price)}</td>
              <td>{money.format(item.line_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="bill">
        <span>Subtotal</span>
        {money.format(order.subtotal)}
      </div>
      <div className="bill">
        <span>Delivery fee</span>
        {money.format(order.delivery_fee)}
      </div>
      <div className="bill total">
        <span>Order total</span>
        {money.format(order.total)}
      </div>
      {cancelled && (
        <>
          <div className="bill">
            <span>Full refund</span>−{money.format(order.total)}
          </div>
          <div className="bill total">
            <span>Net total</span>₹0
          </div>
        </>
      )}
      <p>Simulated order. No payment was collected.</p>
      <button className="primary" onClick={() => window.print()}>
        <Printer size={17} />
        Print or save as PDF
      </button>
    </section>
  );
}
