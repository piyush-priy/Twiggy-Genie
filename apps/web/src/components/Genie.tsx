"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  ConciergeBell,
  Heart,
  History,
  LogOut,
  MapPin,
  Menu,
  MessageCircle,
  Mic,
  PanelLeft,
  Plus,
  ReceiptText,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Store,
  Truck,
  Utensils,
  X,
} from "lucide-react";
import { AppIcon } from "./AppIcon";
import { useVoiceInput } from "./useVoiceInput";
import { Account } from "./Account";
import { CartPanel } from "./CartPanel";
import { Invoice } from "./Invoice";
import { isApproval, reviewText } from "@/lib/ordering";
import { Dishes, Marker, Photo } from "./Dishes";
import { MenuView, Restaurants } from "./Restaurants";
import {
  curated,
  type Dish,
  type Limits,
  type Message,
  type Order,
  type Preview,
  type RestaurantMenu,
  type Trace,
} from "@/lib/menu";
import {
  readLocal,
  waitForCatalogue,
  request,
  RequestError,
  type HomeData,
  type Receipt,
  type Review,
} from "@/lib/client";

type Panel =
  | "profile"
  | "signup"
  | "login"
  | "dish"
  | "preview"
  | "replace"
  | "filters"
  | "cancel"
  | "orders"
  | "invoice"
  | "saved"
  | "history"
  | "browse";
type Chat = { title: string; messages: Message[] };
const cuisines = [
  ["North Indian", "Paneer Butter"],
  ["South Indian", "Dosa"],
  ["Chinese", "Noodles"],
  ["Street Food", "Pav Bhaji"],
  ["Desserts", "Gulab Jamun"],
];
const prompts: [string, string, { limits?: Limits; cuisine?: string }][] = [
  ["🔥", "Something spicy", { limits: { min_spice: 4 } }],
  ["💸", "Under ₹300", { limits: { max_total: 300 } }],
  ["⚡", "In 30 min", { limits: { max_eta: 30 } }],
  ["🍨", "Sweet treats", { cuisine: "Desserts" }],
];
const complete = (status: string) => ["DELIVERED", "CANCELLED"].includes(status);

export function Genie({ wakeUrl }: { wakeUrl?: string }) {
  const [data, setData] = useState<HomeData>();
  const [directory, setDirectory] = useState(false);
  const [menu, setMenu] = useState<RestaurantMenu>();
  const home = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [panel, setPanel] = useState<Panel>();
  const [drawer, setDrawer] = useState<"nav" | "cart">();
  const [collapsed, setCollapsed] = useState(false);
  const [selected, setSelected] = useState<Dish>();
  const [saved, setSaved] = useState<Dish[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [invoiceId, setInvoiceId] = useState("");
  const invoice = orders.find((o) => o.order_id === invoiceId);
  const [cancelId, setCancelId] = useState("");
  const [chats, setChats] = useState<Chat[]>([]);
  const [chat, setChat] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [limits, setLimits] = useState<Limits>({});
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [chatReview, setChatReview] = useState<Preview>();
  const [spiceOffer, setSpiceOffer] = useState<string>();
  const voice = useVoiceInput((audio) => void ask("", audio), setError);
  const [waiting, setWaiting] = useState(false);
  const startup = useRef<AbortController | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [showWakeFrame, setShowWakeFrame] = useState(false);
  useEffect(() => {
    if (!connecting || !wakeUrl) return;
    // Render can serve its startup page only on a document navigation.
    // Keep that page isolated and remove it as soon as polling ends.
    const timer = setTimeout(() => setShowWakeFrame(true), 15_000);
    return () => {
      clearTimeout(timer);
      setShowWakeFrame(false);
    };
  }, [connecting, wakeUrl]);
  const modal = useRef<HTMLDialogElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const user = data?.profile;
  const guest = user?.account_type !== "registered";
  const name = guest ? "Guest" : user.email.split("@")[0];
  const picks = curated(data?.dishes ?? []);
  const suggestions = picks.length >= 3 ? picks : (data?.dishes ?? []);
  const visible = [...suggestions.slice(offset), ...suggestions.slice(0, offset)].slice(0, 3);
  const active = orders.find((o) => !complete(o.status));
  const key = "twiggy:" + user?.id;

  function open(next?: Panel) {
    setSpiceOffer(undefined);
    voice.cancel();
    setError("");
    setPanel(next);
    setDrawer(undefined);
  }

  function showDirectory(show: boolean) {
    setChatReview(undefined);
    open();
    setMenu(undefined);
    setDirectory(show);
    home.current?.scrollTo(0, 0);
  }

  function visit(id: string, filters?: Limits) {
    if (busy) return;
    previousFocus.current = panel ? null : (document.activeElement as HTMLElement);
    void run(async () => {
      const result = await request<RestaurantMenu>("menu", { restaurant_id: id, limits: filters });
      open();
      setMenu(result);
    });
  }

  function leaveMenu() {
    setMenu(undefined);
    requestAnimationFrame(() => previousFocus.current?.focus({ preventScroll: true }));
  }

  async function run(task: () => Promise<void>) {
    voice.cancel();
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof RequestError ? e.message : "Unable to connect. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function load(action = "start", values: object = {}, onInvalid?: (error: RequestError) => void) {
    await run(async () => {
      if (action === "start") {
        const controller = new AbortController();
        startup.current = controller;
        setConnecting(true);
        try {
          await waitForCatalogue(controller.signal, wakeUrl);
          if (controller.signal.aborted) return;
        } finally {
          if (startup.current === controller) setConnecting(false);
        }
      }
      if (action === "logout") {
        await request("logout");
        action = "start";
      }
      const result = await request<HomeData>(action, values).catch((error) => {
        if (onInvalid && error instanceof RequestError) {
          onInvalid(error);
          return;
        }
        throw error;
      });
      if (!result) return;
      const prefix = "twiggy:" + result.profile.id;
      setSaved(readLocal(prefix + ":saved", []));
      setOrders(result.orders);
      setInvoiceId("");
      setChats(readLocal(prefix + ":chats", []));
      setChat([]);
      setText("");
      setData(result);
      setOffset(0);
      setLimits({});
      showDirectory(false);
      if (result.cartNotice) setError(result.cartNotice);
      else if (
        (action === "login" || action === "signup") &&
        result.cart.item_count &&
        window.innerWidth <= 1100
      )
        setDrawer("cart");
    });
  }
  useEffect(() => {
    // React development mode mounts twice. Start only after the mount settles.
    const timer = setTimeout(() => void load(), 0);
    return () => {
      clearTimeout(timer);
      startup.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (panel) modal.current?.showModal();
    else modal.current?.close();
  }, [panel]);
  useEffect(() => {
    const requests = messages.current?.querySelectorAll(".me");
    if (requests?.length) requests.item(requests.length - 1).scrollIntoView({ block: "start" });
  }, [chat, waiting]);
  useEffect(() => {
    if (!active) return;
    const stream = new EventSource("/api/tracking?id=" + encodeURIComponent(active.order_id));
    stream.addEventListener("order", (e) => {
      const update = JSON.parse(e.data);
      setOrders((old) => {
        const next = old.map((o) =>
          o.order_id === update.order_id ? { ...o, status: update.status } : o,
        );
        return next;
      });
      if (complete(update.status)) stream.close();
    });
    return () => stream.close();
  }, [active?.order_id, key]);

  function newChat() {
    showDirectory(false);
    setChat([]);
    setText("");
    setLimits({});
    input.current?.focus();
  }

  function toggle(dish: Dish) {
    const next = saved.some((d) => d.id === dish.id)
      ? saved.filter((d) => d.id !== dish.id)
      : [...saved, dish];
    setSaved(next);
    localStorage.setItem(key + ":saved", JSON.stringify(next));
  }

  async function ask(value: string, audio?: Blob, preset?: { cuisine?: string; limits?: Limits }) {
    const query = value.trim();
    if ((!query && !audio) || busy || !user || !data) return;
    showDirectory(false);
    let next: Message[] = [...chat, { text: audio ? "Voice message" : query, from: "me" }];
    if (!audio) setText("");
    setChat(next);
    setWaiting(true);
    await run(async () => {
      const trace: Trace[] = [];
      function respond(text: string) {
        setChat([...next, { from: "genie", text, trace: [...trace] }]);
        setWaiting(false);
      }
      if (chatReview) {
        if (!audio && isApproval(query)) {
          try {
            const receipt = await request<Receipt>("approve", {
              review: chatReview.review,
              second: !!chatReview.second,
              answer: query,
            });
            trace.push({
              name: "place_order",
              detail: receipt.second ? "Second confirmation needed" : "Placed",
            });
            if (receipt.second) {
              const second = { ...chatReview, second: true };
              setChatReview(second);
              respond(reviewText(second, user.budget));
              return;
            }
            recordOrder(chatReview, receipt);
            respond(
              "Order placed at " +
                chatReview.restaurant!.name +
                " for ₹" +
                receipt.order.total +
                ". Track it above or open My orders for your invoice.",
            );
          } catch (error) {
            respond(
              error instanceof RequestError
                ? error.message
                : "I couldn’t verify placement. Check My orders before trying again.",
            );
          }
          return;
        }
        await request("dismiss");
        if (/^(no|nope|cancel|stop|never mind|don’t|don't|nahi)[.!]*$/i.test(query)) {
          respond("I didn’t place the order. Your cart is unchanged.");
          return;
        }
      }
      const results = [...chat].reverse().filter((message) => message.dishes);
      const choices = results[0]?.dishes ?? (chat.length ? [] : visible);
      const earlier = results[1]?.dishes;
      const previousChoice =
        choices.length === 1 &&
        earlier &&
        earlier.length <= 2 &&
        (earlier.length === 1 || earlier.some((d) => d.id === choices[0]!.id))
          ? earlier.find((d) => d.id !== choices[0]!.id)
          : undefined;
      const previousLimits = results[0]?.dishes?.[0]?.limits;
      const cartSpice = data.cart.constraints?.max_spice;
      const context = {
        spiceOffer,
        preset,
        cartLines: data.cart.items.map(({ name, quantity }) => ({ name, quantity })),
        cartRestaurant: data.cart.restaurant?.name,
        lastReply: chat.at(-1)?.question,
        chatLimits:
          cartSpice === undefined ? previousLimits : { ...previousLimits, max_spice: cartSpice },
        lastSearch: results[0]?.search,
        previousChoice,
        pendingAdd: chat.at(-1)?.pendingAdd,
        choices: choices.map(({ id, name, restaurantId, limits, price, restaurant }) => ({
          price,
          restaurant,
          id,
          name,
          restaurantId,
          limits,
        })),
        cartVersion: data.cart.cart_version,
        limits,
        previous: chat
          .filter((m) => m.from === "me")
          .slice(-5)
          .map((m) => m.text),
      };
      let payload: RequestInit;
      if (audio) {
        const body = new FormData();
        body.append("audio", audio, "request");
        body.append("context", JSON.stringify(context));
        payload = { body };
      } else {
        payload = {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...context, text: query }),
        };
      }
      const res = await fetch("/api/chat", { method: "POST", ...payload });
      if (!res.ok || !res.body) throw new RequestError(audio ? "VOICE_FAILED" : "UNAVAILABLE");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += chunk.value;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const event = JSON.parse(line);
          if (event.usage) continue;
          if (event.transcript) {
            next = [...chat, { text: event.transcript, from: "me" }];
            setChat(next);
            continue;
          }
          if (event.trace) trace.push(event.trace);
          if (event.spiceOffer) setSpiceOffer(event.spiceOffer);
          if (event.cart) setData({ ...data, cart: event.cart });
          if (event.checkout) {
            if (guest) {
              respond(
                "Please sign in or create an account to check out. Your cart is saved for sign-in.",
              );
              return;
            }
            try {
              const { preview: bill } = await request<Review>("preview", {
                chat: true,
                filters: event.filters,
              });
              trace.push({ name: "preview_order", detail: "₹" + bill.total });
              setData({ ...data, cart: bill });
              setChatReview(bill);
              setChat([
                ...next,
                {
                  from: "genie",
                  text: reviewText(bill, user.budget),
                  trace: [...trace],
                  dishes: event.dishes,
                  search: event.search,
                },
              ]);
              setWaiting(false);
            } catch (error) {
              respond(
                error instanceof RequestError
                  ? error.message
                  : "I couldn’t review the order. Please try again.",
              );
            }
            return;
          }
          const reply: Message = {
            text: event.text ?? "Checking menus…",
            from: "genie",
            dishes: event.dishes,
            search: event.search,
            pendingAdd: event.pendingAdd,
            question:
              event.kind === "clarify" || event.pendingAdd ? event.text?.slice(0, 600) : undefined,
            trace: [...trace],
          };
          const updated = [...next, reply];
          setChat(updated);
          setWaiting(false);
          if (event.text) {
            const title = updated[0]!.text;
            const history = [
              {
                title,
                messages: updated
                  .filter(
                    (m) => !m.trace?.some((t) => t.name === "preview_order" || t.name === "place_order"),
                  )
                  .slice(-20),
              },
              ...chats.filter((c) => c.title !== title),
            ].slice(0, 10);
            setChats(history);
            localStorage.setItem(key + ":chats", JSON.stringify(history));
          }
        }
      }
    });
    setWaiting(false);
  }

  function edit(id: string, quantity: number, dish?: Dish, replace = false) {
    setChatReview(undefined);
    if (!data) return;
    if (dish && dish.restaurantCity !== data.profile.city) {
      setError("Choose a restaurant in " + data.profile.city + " for this delivery address.");
      return;
    }
    if (dish && data.cart.restaurant && dish.restaurantId !== data.cart.restaurant.id && !replace) {
      setSelected(dish);
      open("replace");
      return;
    }
    void run(async () => {
      const { cart } = await request<Pick<HomeData, "cart">>("edit", {
        dish_id: id,
        quantity,
        expected_cart_version: data.cart.cart_version,
        replace_cart: replace,
        constraints: dish?.limits,
      });
      setData({ ...data, cart });
      open();
      if (window.innerWidth <= 1100) setDrawer("cart");
    });
  }
  function review() {
    setChatReview(undefined);
    void run(async () => {
      setPreview((await request<Review>("preview")).preview);
      open("preview");
    });
  }
  function recordOrder(preview: Preview, receipt: Receipt) {
    if (!data) return;
    const order: Order = {
      ...receipt.order,
      restaurant_name: preview.restaurant!.name,
      items: preview.items,
      delivery_fee: preview.delivery_fee,
      subtotal: preview.subtotal,
      delivery_address: preview.delivery_address,
      city: data.profile.city,
    };
    setOrders((old) => [order, ...old]);
    setData({ ...data, cart: receipt.cart });
    setPreview(undefined);
    setChatReview(undefined);
    setMenu(undefined);
    setDirectory(false);
  }
  function approve() {
    if (!preview || !data) return;
    void run(async () => {
      const receipt = await request<Receipt>("approve", {
        second: !!preview.second,
        review: preview.review,
      });
      if (receipt.second) {
        setPreview({ ...preview, second: true });
        return;
      }
      recordOrder(preview, receipt);
      setChat([
        ...chat,
        {
          from: "genie",
          text:
            "Order placed at " +
            preview.restaurant!.name +
            " for ₹" +
            receipt.order.total +
            ". Follow its progress above.",
        },
      ]);
      open("orders");
    });
  }
  function showOrders() {
    if (busy) return;
    void run(async () => {
      const history = await request<{ orders: Order[] }>("orders");
      setOrders(history.orders);
      open("orders");
    });
  }
  function cancel() {
    void run(async () => {
      await request("cancel", { order_id: cancelId });
      const next = orders.map((o) => (o.order_id === cancelId ? { ...o, status: "CANCELLED" } : o));
      setOrders(next);
      open("orders");
    });
  }

  const cards = (list: Dish[], showRestaurant = true) => (
    <Dishes
      city={user?.city}
      dishes={list}
      visit={showRestaurant ? visit : undefined}
      saved={saved.map((d) => d.id)}
      busy={busy}
      toggle={toggle}
      select={(dish) => {
        setSelected(dish);
        open("dish");
      }}
      add={(dish) =>
        edit(dish.id, 1 + (data?.cart.items.find((i) => i.dish_id === dish.id)?.quantity ?? 0), dish)
      }
    />
  );
  const alert = error && (
    <div role="alert" className="error">
      {error}
      {!data && <button disabled={busy} onClick={() => void load()}>Retry</button>}
      {data && <button onClick={() => setError("")} aria-label="Dismiss">
        <AppIcon icon={X} size={16} />
      </button>}
    </div>
  );

  return (
    <div
      className={"shell" + (collapsed ? " collapsed" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape") setDrawer(undefined);
      }}
    >
      {drawer && (
        <button className="veil" aria-label="Close sidebar" onClick={() => setDrawer(undefined)} />
      )}
      <aside className={"sidebar " + (drawer === "nav" ? "shown" : "")}>
        <div className="brand">
          <span>
            <AppIcon icon={ConciergeBell} size={26} />
            <AppIcon icon={Sparkles} size={12} />
          </span>
          Twiggy<b>Genie</b>
          <button
            aria-label="Collapse menu"
            onClick={() => {
              setCollapsed(true);
              setDrawer(undefined);
            }}
          >
            <AppIcon icon={PanelLeft} size={18} />
          </button>
        </div>
        <button className="primary new" onClick={newChat}>
          <AppIcon icon={Plus} size={20} /> New chat
        </button>
        <nav>
          <button
            disabled={busy || !data}
            onClick={() => showDirectory(true)}
            aria-current={directory || menu ? "page" : undefined}
          >
            <AppIcon icon={Store} />
            Restaurants
          </button>
          <button onClick={() => open("browse")}>
            <AppIcon icon={Utensils} />
            Explore menu
          </button>
          <button disabled={busy} onClick={showOrders}>
            <AppIcon icon={ReceiptText} />
            My orders
          </button>
          <button onClick={() => open("saved")}>
            <AppIcon icon={Heart} />
            Favourites
          </button>
          <button onClick={() => open("history")}>
            <AppIcon icon={History} />
            Chat history
          </button>
        </nav>
        <section className="cuisines">
          <h4>Browse cuisines</h4>
          {cuisines.map(([label, photo]) => (
            <button
              key={label}
              disabled={busy}
              onClick={() => void ask(label!, undefined, { cuisine: label })}
            >
              <Photo name={photo!} />
              {label}
            </button>
          ))}
        </section>
        <footer>
          <button className="side-link" onClick={() => open("profile")}>
            <AppIcon icon={SlidersHorizontal} size={18} />
            Preferences
          </button>
          <button className="identity" onClick={() => open(guest ? "login" : "profile")}>
            <span>
              <AppIcon icon={CircleUserRound} size={23} />
            </span>
            <div>
              <strong>{name}</strong>
              <small>{guest ? "Sign in or sign up" : user?.email}</small>
            </div>
            <AppIcon icon={ChevronRight} size={16} />
          </button>
        </footer>
      </aside>
      <main>
        <header>
          <button
            className="expand"
            aria-label="Open navigation"
            onClick={() => (window.innerWidth <= 900 ? setDrawer("nav") : setCollapsed(false))}
          >
            <AppIcon icon={Menu} size={21} />
          </button>
          <button className="location" onClick={() => open("profile")}>
            <AppIcon icon={MapPin} size={19} />
            <span>{user?.city ?? "Bengaluru"}</span>
            <AppIcon icon={ChevronDown} size={15} />
          </button>
          <div className="spacer" />
          <button
            className="diet"
            aria-pressed={user?.diet === "veg" || user?.diet === "jain"}
            disabled={!user || busy}
            onClick={() =>
              user?.diet === "nonveg" ? void load("profile", { diet: "veg" }) : open("profile")
            }
          >
            Veg only <span />
          </button>
          <button className="cart-open" onClick={() => setDrawer("cart")} aria-label="Open cart">
            <AppIcon icon={ShoppingBag} size={20} />
            {data?.cart.item_count || ""}
          </button>
        </header>
        {connecting && wakeUrl && showWakeFrame && (
          <iframe
            hidden
            title="Service readiness"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={new URL("/ready", wakeUrl).href}
          />
        )}
        {!data && (connecting || busy) && (
          <div role="status" className="startup">
            {connecting
              ? "Connecting to Twiggy… After a quiet period, startup can take a minute. We’ll keep checking automatically."
              : "Loading nearby restaurants…"}
          </div>
        )}
        {active && (
          <button className="tracking" disabled={busy} onClick={showOrders}>
            <AppIcon icon={ReceiptText} size={16} />
            {active.restaurant_name} · {active.status.replaceAll("_", " ")}
            <AppIcon icon={ChevronRight} size={16} />
          </button>
        )}
        {menu && (
          <MenuView
            deliveryCity={user?.city}
            key={menu.restaurant.id}
            menu={menu}
            back={leaveMenu}
            backLabel={directory || !chat.length ? "Back to restaurants" : "Back to chat"}
            cards={(list) => cards(list, false)}
          />
        )}
        {directory || chat.length === 0 ? (
          <div ref={home} className="welcome" hidden={!!menu}>
            <div className="welcome-inner">
              {directory ? (
                <button className="link return-link" onClick={() => showDirectory(false)}>
                  <AppIcon icon={ArrowLeft} size={17} />
                  {chat.length ? "Back to chat" : "Back to home"}
                </button>
              ) : (
                <>
                  <div className="greeting">
                    <img className="genie" src="/genie.webp" alt="Genie, your food assistant" />
                    <div>
                      <h1>
                        What are you <em>craving?</em>
                      </h1>
                      <p>Tell me what you’re in the mood for, and I’ll find it for you.</p>
                    </div>
                  </div>
                  <div className="prompts">
                    {prompts.map(([icon, title, preset]) => (
                      <button
                        key={title}
                        disabled={busy || !user}
                        onClick={() => void ask(title!, undefined, preset)}
                      >
                        <span>{icon}</span>
                        {title}
                      </button>
                    ))}
                  </div>
                  <section className="picks">
                    <div className="picks-title">
                      <AppIcon icon={Sparkles} size={21} />
                      <h2>Genie’s picks</h2>
                      <div className="spacer" />
                      <span className="delivery-offer">
                        <AppIcon icon={Truck} size={16} />
                        Free delivery on ₹500+
                      </span>
                      {[-1, 1].map((direction) => (
                        <button
                          key={direction}
                          disabled={suggestions.length < 4}
                          aria-label={direction === 1 ? "Next dishes" : "Previous dishes"}
                          onClick={() =>
                            setOffset((offset + direction + suggestions.length) % suggestions.length)
                          }
                        >
                          {direction === 1 ? (
                            <AppIcon icon={ChevronRight} size={17} />
                          ) : (
                            <AppIcon icon={ChevronLeft} size={17} />
                          )}
                        </button>
                      ))}
                    </div>
                    {visible.length ? (
                      cards(visible)
                    ) : data ? (
                      <p>No matching dishes. Check your preferences.</p>
                    ) : (
                      <div className="dishes">
                        {[1, 2, 3].map((i) => (
                          <div key={i} className="placeholder" />
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
              {data && (
                <Restaurants
                  key={directory ? "all" : "featured"}
                  restaurants={data.restaurants}
                  city={data.profile.city}
                  choose={visit}
                  busy={busy}
                  showAll={directory}
                  expand={() => showDirectory(true)}
                />
              )}
            </div>
          </div>
        ) : (
          <div className="messages" ref={messages} aria-live="polite" hidden={!!menu}>
            <div>
              {chat.map((message, i) => (
                <section key={i} className={message.from}>
                  {message.from === "genie" && <img src="/genie.webp" alt="Genie" />}
                  <p
                    className={
                      message.trace?.some(
                        (t) => t.name === "preview_order" || t.detail === "Second confirmation needed",
                      )
                        ? "chat-bill"
                        : ""
                    }
                  >
                    {message.text}
                  </p>
                  {!!message.trace?.length && (
                    <details>
                      <summary>View activity · {message.trace.length} calls</summary>
                      {message.trace.map((t, j) => (
                        <div key={j} title={t.name}>
                          {t.name === "search_restaurants"
                            ? "Searched nearby"
                            : t.name === "get_menu"
                              ? "Checked a menu"
                              : t.name.replaceAll("_", " ")}{" "}
                          · {t.detail}
                        </div>
                      ))}
                    </details>
                  )}
                  {!!message.dishes?.length && cards(message.dishes)}
                </section>
              ))}
              {waiting && <p className="waiting">One moment…</p>}
            </div>
          </div>
        )}
        <div className="compose">
          {!panel && alert}
          {voice.state !== "idle" ? (
            <form
              className="voice-bar"
              onSubmit={(e) => {
                e.preventDefault();
                voice.send();
              }}
            >
              <button type="button" aria-label="Cancel recording" onClick={voice.cancel}>
                <AppIcon icon={X} size={20} />
              </button>
              <span role="status">
                {voice.state === "starting"
                  ? "Allow microphone access…"
                  : voice.state === "sending"
                    ? "Finishing…"
                    : "Listening"}
              </span>
              {voice.state === "recording" && (
                <span className="voice-time">0:{String(voice.seconds).padStart(2, "0")} / 0:30</span>
              )}
              <button type="submit" className="send" disabled={voice.state !== "recording"}>
                Send to Gemini
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void ask(text);
              }}
            >
              <button
                type="button"
                className={Object.keys(limits).length ? "filtered" : ""}
                title="Search filters"
                aria-label="Search filters"
                onClick={() => open("filters")}
              >
                <AppIcon icon={SlidersHorizontal} size={19} />
              </button>
              <input
                ref={input}
                maxLength={500}
                placeholder="Ask Genie for a dish, cuisine or craving…"
                value={text}
                onChange={(e) => setText(e.target.value)}
                aria-label="Message Genie"
              />
              <button
                type="button"
                aria-label="Voice input"
                title="Record a voice search for Gemini"
                disabled={busy || !user}
                onClick={() => void voice.start()}
              >
                <AppIcon icon={Mic} size={21} />
              </button>
              <button className="send" disabled={busy || !user} aria-label="Send message">
                <AppIcon icon={ArrowUp} size={23} />
              </button>
            </form>
          )}
        </div>
      </main>
      <aside className={"cart " + (drawer === "cart" ? "shown" : "")}>
        <CartPanel
          visit={visit}
          cart={data?.cart}
          user={user}
          busy={busy}
          close={() => setDrawer(undefined)}
          edit={() => open("profile")}
          change={edit}
          review={guest ? () => open("login") : review}
        />
      </aside>
      <dialog
        ref={modal}
        className={
          panel === "invoice" ? "invoice-dialog" : panel === "browse" || panel === "saved" ? "wide" : ""
        }
        onCancel={() => open()}
        onClick={(e) => {
          if (e.target === modal.current) open();
        }}
      >
        <div className="inside">
          <button className="close" aria-label="Close" onClick={() => open()}>
            <AppIcon icon={X} size={20} />
          </button>
          {panel && alert}
          {(panel === "login" || panel === "profile" || panel === "signup") && (
            <>
              <Account
                key={panel}
                mode={panel}
                user={user}
                busy={busy}
                submit={load}
                switchMode={open}
              />
              {panel === "profile" && !guest && (
                <button className="link signout" onClick={() => void load("logout")}>
                  <AppIcon icon={LogOut} size={16} />
                  Sign out
                </button>
              )}
            </>
          )}
          {panel === "filters" && (
            <form
              className="account"
              onSubmit={(e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget);
                setLimits(
                  Object.fromEntries(
                    [...fields].filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)]),
                  ),
                );
                open();
              }}
            >
              <h2>Search filters</h2>
              <label>
                Maximum total (₹)
                <input name="max_total" type="number" min={1} defaultValue={limits.max_total} />
              </label>
              <label>
                Delivery within (minutes)
                <input name="max_eta" type="number" min={1} defaultValue={limits.max_eta} />
              </label>
              <label>
                Minimum spice level (0–5)
                <input name="min_spice" min={0} max={5} type="number" defaultValue={limits.min_spice} />
              </label>
              <button className="primary">Apply filters</button>
              <button
                type="button"
                className="link"
                onClick={() => {
                  setLimits({});
                  open();
                }}
              >
                Clear filters
              </button>
            </form>
          )}
          {panel === "browse" && (
            <>
              <h2>Explore menu</h2>
              <p>Selected restaurants in {user?.city}</p>
              {cards(data?.dishes ?? [])}
            </>
          )}
          {panel === "saved" && (
            <>
              <h2>Favourites</h2>
              {saved.length ? cards(saved) : <p>Tap the heart on a dish to save it here.</p>}
            </>
          )}
          {panel === "history" && (
            <>
              <h2>Chat history</h2>
              {!chats.length && <p>Your recent chats on this device will appear here.</p>}
              {chats.map((c) => (
                <button
                  key={c.title}
                  className="history"
                  onClick={() => {
                    setChat(c.messages);
                    showDirectory(false);
                  }}
                >
                  <AppIcon icon={MessageCircle} size={17} />
                  {c.title}
                </button>
              ))}
            </>
          )}
          {panel === "dish" && selected && (
            <>
              <Photo name={selected.name} />
              <h2>
                <Marker dish={selected} />
                {selected.name}
              </h2>
              <p>
                {selected.restaurant} ·{" "}
                {selected.restaurantCity === user?.city
                  ? selected.eta_minutes + " min"
                  : (selected.restaurantCity ?? "Check menu")}{" "}
                · ★ {selected.rating}
              </p>
              <p>
                Spice level {selected.spice_level}/5 ·{" "}
                {selected.jain_friendly
                  ? "Jain friendly"
                  : selected.veg_type === "veg"
                    ? "Vegetarian"
                    : selected.veg_type === "egg"
                      ? "Contains egg"
                      : "Non-vegetarian"}
              </p>
              <p>Listed allergens — {selected.allergens.join(", ") || "None"}</p>
              {menu?.restaurant.id !== selected.restaurantId && (
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => visit(selected.restaurantId, selected.limits)}
                >
                  View {selected.restaurant} menu <AppIcon icon={ChevronRight} size={16} />
                </button>
              )}
              {selected.restaurantCity !== user?.city ? (
                <p className="warning">
                  {selected.restaurantCity
                    ? "This restaurant doesn’t deliver to " + user?.city + "."
                    : "Open the restaurant menu to check delivery availability."}
                </p>
              ) : (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    edit(
                      selected.id,
                      1 + (data?.cart.items.find((i) => i.dish_id === selected.id)?.quantity ?? 0),
                      selected,
                    )
                  }
                >
                  Add to cart · ₹{selected.price}
                </button>
              )}
            </>
          )}
          {panel === "replace" && selected && (
            <>
              <h2>Start a new cart?</h2>
              <p>
                {selected.name} is from {selected.restaurant}. This will replace everything in your
                current cart.
              </p>
              <button
                className="primary"
                disabled={busy}
                onClick={() => edit(selected.id, 1, selected, true)}
              >
                Replace cart
              </button>
              <button className="link" onClick={() => open()}>
                Keep my cart
              </button>
            </>
          )}
          {panel === "preview" && preview && (
            <>
              <h2>{preview.second ? "Confirm the amount" : "Review your order"}</h2>
              <p>
                {preview.restaurant?.name} · {preview.eta_minutes} min
              </p>
              <p>Deliver to {preview.delivery_address}</p>
              {preview.items.map((i) => (
                <div className="bill" key={i.dish_id}>
                  <span>
                    {i.quantity} × {i.name}
                  </span>
                  ₹{i.line_total}
                </div>
              ))}
              <div className="bill">
                <span>Delivery</span>₹{preview.delivery_fee}
              </div>
              <div className="bill total">
                <span>Total</span>₹{preview.total}
              </div>
              {preview.exceeds_budget && (
                <p className="warning">This exceeds your ₹{user?.budget} budget.</p>
              )}
              {preview.second && <p>This order exceeds ₹2,000. Confirm again to place it.</p>}
              <button className="primary" disabled={busy} onClick={approve}>
                {preview.second
                  ? "Confirm again"
                  : preview.exceeds_budget
                    ? "Approve over budget"
                    : "Yes, confirm"}{" "}
                · ₹{preview.total}
              </button>
              <button className="link" onClick={() => open()}>
                Go back
              </button>
            </>
          )}
          {panel === "invoice" && invoice && <Invoice order={invoice} back={() => open("orders")} />}
          {panel === "orders" && (
            <>
              <h2>My orders</h2>
              {!orders.length && (
                <p>
                  {guest
                    ? "Sign in to see your past orders and invoices."
                    : "Your orders and invoices will appear here."}
                </p>
              )}
              {guest && (
                <button className="primary" onClick={() => open("login")}>
                  Sign in
                </button>
              )}
              {orders.map((o) => (
                <section className="order" key={o.order_id}>
                  <strong>
                    {o.restaurant_name} · ₹{o.total}
                  </strong>
                  <p>{new Date(o.placed_at).toLocaleString()}</p>
                  <b>{o.status.replaceAll("_", " ")}</b>
                  <p className="ordered-items">
                    {o.items.map((i) => i.quantity + " × " + i.name).join(", ")}
                  </p>
                  <button
                    className="link"
                    onClick={() => {
                      setInvoiceId(o.order_id);
                      open("invoice");
                    }}
                  >
                    <ReceiptText size={17} />
                    View invoice
                  </button>
                  {["PLACED", "ACCEPTED"].includes(o.status) && (
                    <p>You can cancel until the kitchen starts preparing your order.</p>
                  )}
                  {["PLACED", "ACCEPTED"].includes(o.status) && (
                    <button
                      className="link"
                      onClick={() => {
                        setCancelId(o.order_id);
                        open("cancel");
                      }}
                    >
                      Cancel order
                    </button>
                  )}
                </section>
              ))}
            </>
          )}
          {panel === "cancel" && (
            <>
              <h2>Cancel this order?</h2>
              <p>The restaurant may start preparing it soon.</p>
              <button className="primary" onClick={cancel} disabled={busy}>
                Yes, cancel order
              </button>
              <button className="link" onClick={() => open("orders")}>
                Keep order
              </button>
            </>
          )}
        </div>
      </dialog>
    </div>
  );
}
