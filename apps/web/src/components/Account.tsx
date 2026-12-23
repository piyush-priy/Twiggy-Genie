import { useRef, useState } from "react";
import { z } from "zod";
import type { RequestError } from "@/lib/client";
import { LocateFixed } from "lucide-react";
import { allergyLabels, cities, diets, type Profile } from "@/lib/menu";

type Props = {
  mode: "login" | "signup" | "profile";
  user?: Profile;
  busy: boolean;
  submit: (action: string, input: object, onInvalid: (error: RequestError) => void) => void;
  switchMode: (mode: "login" | "signup") => void;
};

export function Account({ mode, user, busy, submit, switchMode }: Props) {
  const editing = mode === "profile";
  const guest = editing && user?.account_type !== "registered";
  const labels = {
    ...allergyLabels,
    ...Object.fromEntries(
      (editing ? (user?.allergens ?? []) : [])
        .filter((key) => !Object.hasOwn(allergyLabels, key))
        .map((key) => [key, key]),
    ),
  };
  const [pin, setPin] = useState<{ lat: number; lng: number }>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [locating, setLocating] = useState(false);
  const [addressChanged, setAddressChanged] = useState(false);
  const locationRequest = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  function showErrors(next: Record<string, string>) {
    setErrors(next);
    requestAnimationFrame(() => {
      const field = form.current?.querySelector<HTMLElement>('[aria-invalid="true"],[role="alert"]');
      field?.focus();
      field?.scrollIntoView({ block: "center" });
    });
  }
  function invalid(error: RequestError) {
    if (error.code === "EMAIL_IN_USE")
      return showErrors({ email: "This email is already registered. Sign in or use another email." });
    if (error.code !== "INVALID_INPUT") return showErrors({ form: error.message });
    const hints: Record<string, string> = {
      email: "Enter a valid email, like name@example.com.",
      password: "Use between 8 and 256 characters.",
      address: "Enter a delivery address of up to 500 characters.",
      city: "Select a supported city.",
      diet: "Choose a diet from the list.",
      budget: "Enter a whole rupee amount from ₹0 to ₹2,14,74,83,647.",
      allergens: "Choose up to 50 allergies from the list.",
    };
    const next: Record<string, string> = {};
    for (const path of error.fields) {
      const key = path.split(".")[0]!;
      if (hints[key]) next[key] = hints[key];
      if (key === "lat" || key === "lng") {
        setPin(undefined);
        setNotice("");
        next.form = "We couldn’t use your location. Submit again to use the city estimate.";
      }
    }
    showErrors(
      Object.keys(next).length
        ? next
        : { form: "We couldn’t validate this form. Refresh the page and try again." },
    );
  }
  function field(name: string) {
    return {
      name,
      "aria-invalid": !!errors[name],
      "aria-describedby": errors[name] ? "issue-" + name : undefined,
    };
  }
  function issue(name: string) {
    return (
      errors[name] && (
        <span className="field-error" id={"issue-" + name} role="alert" tabIndex={-1}>
          {errors[name]}
        </span>
      )
    );
  }
  const [notice, setNotice] = useState("");
  function locate() {
    const id = ++locationRequest.current;
    if (!navigator.geolocation)
      return setNotice("Location unavailable. You can continue with your address.");
    setLocating(true);
    setNotice("Getting your location…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (locationRequest.current !== id) return;
        setLocating(false);
        setPin({ lat: coords.latitude, lng: coords.longitude });
        setNotice("Using your current location for delivery estimates.");
      },
      () => {
        if (locationRequest.current !== id) return;
        setLocating(false);
        setNotice("Location unavailable. You can still continue with your delivery address.");
      },
      { timeout: 8000 },
    );
  }
  return (
    <form
      ref={form}
      noValidate
      onChange={(e) => {
        const name = e.target.getAttribute("name");
        if (!name) return;
        setErrors((old) => {
          const next = { ...old };
          delete next[name];
          delete next.form;
          return next;
        });
        if (name === "city" || name === "address") {
          setAddressChanged(true);
          locationRequest.current++;
          setLocating(false);
          setPin(undefined);
          setNotice("");
        }
      }}
      className="account"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        const value = (key: string) => String(fields.get(key) ?? "").trim();
        const email = value("email");
        const password = String(fields.get("password") ?? "");
        const address = value("address");
        const budget = value("budget");
        const problems: Record<string, string> = {};
        if (!editing) {
          if (!email) problems.email = "Enter your email address.";
          else if (!z.string().email().max(254).safeParse(email).success)
            problems.email = "Enter a valid email, like name@example.com.";
          if (!password) problems.password = "Enter your password.";
          else if (password.length < 8 || password.length > 256)
            problems.password = "Use between 8 and 256 characters.";
        }
        if (mode !== "login") {
          if (!guest && !address)
            problems.address = "Enter your house or flat number, street and locality.";
          else if (address.length > 500)
            problems.address = "Use 500 characters or fewer for your delivery address.";
          if (!budget) problems.budget = "Enter your usual budget in rupees.";
          else if (!Number.isInteger(Number(budget)) || Number(budget) < 0)
            problems.budget = "Enter a whole rupee amount of ₹0 or more, like ₹500.";
          else if (Number(budget) > 2147483647) problems.budget = "Enter a budget of ₹2,14,74,83,647 or less.";
        }
        if (Object.keys(problems).length) return showErrors(problems);
        setErrors({});
        if (mode === "login") return submit("login", { email, password }, invalid);
        const data = {
          city: value("city"),
          diet: value("diet"),
          allergens: fields.getAll("allergens"),
          budget: Number(budget),
        };
        if (guest && data.city !== user?.city) return submit("demo", data, invalid);
        if (guest || (editing && !pin && address === user?.address && data.city === user.city)) {
          const { city, ...other } = data;
          return submit(mode, other, invalid);
        }
        submit(mode, { ...data, address, ...pin, ...(!editing && { email, password }) }, invalid);
      }}
    >
      <h2>{editing ? "Food preferences" : mode === "login" ? "Sign in" : "Create account"}</h2>
      {issue("form")}
      {!editing && (
        <>
          <label>
            Email
            <input required {...field("email")} type="email" autoComplete="email" />
            {issue("email")}
          </label>
          <label>
            Password
            <input
              required
              {...field("password")}
              minLength={8}
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
            {issue("password")}
            {mode === "signup" && !errors.password && <small>At least 8 characters</small>}
          </label>
        </>
      )}
      {mode !== "login" && (
        <>
          <div className="field-row">
            <label>
              City
              <select {...field("city")} defaultValue={user?.city}>
                {cities.map((city) => (
                  <option key={city}>{city}</option>
                ))}
              </select>
              {issue("city")}
            </label>
            <label>
              Diet
              <select {...field("diet")} defaultValue={user?.diet}>
                {Object.entries(diets).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
              {issue("diet")}
            </label>
          </div>
          {guest ? (
            <p>Guest estimates use the city centre. Changing cities starts a fresh guest cart.</p>
          ) : (
            <>
              <label>
                Delivery address
                <input
                  required
                  {...field("address")}
                  autoComplete="street-address"
                  placeholder="Flat, street and locality"
                  defaultValue={editing ? user?.address : ""}
                />
                {issue("address")}
              </label>
              <div className="location-choice">
                <button
                  className="link"
                  type="button"
                  disabled={busy}
                  onClick={
                    pin || locating
                      ? () => {
                          locationRequest.current++;
                          setLocating(false);
                          setPin(undefined);
                          setNotice("");
                        }
                      : locate
                  }
                >
                  <LocateFixed size={16} />{" "}
                  {locating
                    ? "Cancel location request"
                    : pin
                      ? "Remove current location"
                      : "Use my location (optional)"}
                </button>
                <p role="status">
                  {notice ||
                    (editing && !addressChanged
                      ? "Your saved location is used for delivery estimates."
                      : "Without location access, delivery times are estimated from the city centre.")}
                </p>
              </div>
            </>
          )}
          <label>
            Usual budget (₹)
            <input
              type="number"
              min="0"
              {...field("budget")}
              required
              defaultValue={user?.budget ?? 500}
            />
            {issue("budget")}
          </label>
          <fieldset>
            <legend>Allergies</legend>
            {issue("allergens")}
            {Object.entries(labels).map(([key, label]) => (
              <label className="check" key={key}>
                <input
                  type="checkbox"
                  name="allergens"
                  value={key}
                  defaultChecked={user?.allergens.includes(key)}
                />
                {label}
              </label>
            ))}
          </fieldset>
        </>
      )}
      <button disabled={busy || locating} className="primary">
        {editing ? "Save preferences" : mode === "login" ? "Sign in" : "Create account"}
      </button>
      {!editing && (
        <button
          className="link"
          type="button"
          onClick={() => switchMode(mode === "login" ? "signup" : "login")}
        >
          {mode === "login" ? "New to Twiggy? Create an account" : "Already registered? Sign in"}
        </button>
      )}
    </form>
  );
}
