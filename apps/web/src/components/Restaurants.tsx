import { useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, Clock3, Search, Star, Store, X } from "lucide-react";
import type { Dish, RestaurantMatch, RestaurantMenu } from "@/lib/menu";
import { Photo } from "./Dishes";

// The catalogue has no storefront photos. Use cuisine illustrations for the directory.
const cuisinePhotos: Record<string, string[]> = {
  "North Indian": ["Paneer Butter Masala", "Dal Makhani", "Chole Bhature", "Veg Thali"],
  "South Indian": ["Masala Dosa", "Idli Sambar", "Medu Vada", "Lemon Rice"],
  Chinese: ["Veg Hakka Noodles", "Veg Manchurian", "Chilli Paneer", "Schezwan Fried Rice"],
  "Street Food": ["Bhel Puri", "Vada Pav", "Pani Puri", "Pav Bhaji"],
  Desserts: ["Rasmalai", "Gulab Jamun", "Chocolate Brownie", "Fruit Custard"],
  Healthy: ["Quinoa Salad", "Sprouts Chaat", "Millet Khichdi", "Paneer Tikka Salad"],
  Biryani: ["Biryani"],
  Seafood: ["Fish Fry", "Crab Masala", "Prawn Curry"],
};

function Rating({ value }: { value: number }) {
  return (
    <span className="place-rating" aria-label={`Rating ${value.toFixed(1)} out of 5`}>
      {value.toFixed(1)} <Star size={12} fill="currentColor" />
    </span>
  );
}

function SearchBox({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <div className="find-box">
      <Search size={17} />
      <input
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
      {value && (
        <button aria-label="Clear search" onClick={() => change("")}>
          <X size={16} />
        </button>
      )}
    </div>
  );
}

type ListProps = {
  restaurants: RestaurantMatch[];
  city: string;
  busy: boolean;
  showAll: boolean;
  expand: () => void;
  choose: (id: string) => void;
};

export function Restaurants({ restaurants, city, busy, showAll, expand, choose }: ListProps) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("eta");
  const term = query.trim().toLowerCase();
  const counts = new Map<string, number>();
  const illustrated = restaurants.map((place) => {
    const index = counts.get(place.cuisine) ?? 0;
    counts.set(place.cuisine, index + 1);
    const options = cuisinePhotos[place.cuisine];
    return { ...place, image: options?.[index % options.length] };
  });
  const matches = illustrated.filter((r) =>
    [r.name, r.cuisine].some((field) => field.toLowerCase().includes(term)),
  );
  if (sort === "rating") matches.sort((a, b) => b.rating - a.rating);
  const places = showAll ? matches : illustrated.slice(0, 6);
  return (
    <section className="restaurants" aria-label="Restaurants">
      <div className="places-heading">
        <Store size={21} />
        <h2>{showAll ? "Restaurants in " + city : "Restaurants near you"}</h2>
        {!showAll && (
          <button className="link" onClick={expand}>
            See all ({restaurants.length}) <ChevronRight size={16} />
          </button>
        )}
      </div>
      {showAll && (
        <div className="places-tools">
          <SearchBox label="Restaurant or cuisine" value={query} change={setQuery} />
          <select value={sort} aria-label="Sort restaurants" onChange={(e) => setSort(e.target.value)}>
            <option value="eta">Fastest first</option>
            <option value="rating">Top rated</option>
          </select>
        </div>
      )}
      {!places.length && (
        <p className="empty-results">
          {restaurants.length
            ? "No restaurants match your search. Try another name or cuisine."
            : "No open restaurants match your food preferences here."}
        </p>
      )}
      <div className="places-grid">
        {places.map((place) => {
          return (
            <button key={place.id} className="place" onClick={() => choose(place.id)} disabled={busy}>
              <Photo name={place.image ?? ""} />
              <span className="place-info">
                <strong>{place.name}</strong>
                <span>
                  {place.cuisine} · {place.matching_dishes_count}{" "}
                  {place.matching_dishes_count === 1 ? "dish" : "dishes"}
                </span>
                <span className="place-time">
                  <Clock3 size={14} /> From {place.estimated_eta_minutes} min
                </span>
              </span>
              <Rating value={place.rating} />
              <ChevronRight size={16} />
            </button>
          );
        })}
      </div>
      {!showAll && restaurants.length > places.length && (
        <button className="link all-places" onClick={expand}>
          All restaurants in {city} <ChevronRight size={16} />
        </button>
      )}
    </section>
  );
}

export function MenuView({
  deliveryCity,
  menu,
  back,
  backLabel,
  cards,
}: {
  deliveryCity?: string;
  menu: RestaurantMenu;
  back: () => void;
  backLabel: string;
  cards: (list: Dish[]) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("recommended");
  const { restaurant, dishes } = menu;
  const matches = dishes.filter((d) => d.name.toLowerCase().includes(query.trim().toLowerCase()));
  matches.sort((a, b) => (sort === "price" ? a.price - b.price : b.rating - a.rating));
  return (
    <div className="menu-page">
      <div>
        <button className="link return-link" onClick={back} autoFocus>
          <ArrowLeft size={17} />
          {backLabel}
        </button>
        <div className="menu-banner">
          <div>
            <h1>
              {restaurant.name} <Rating value={restaurant.rating} />
            </h1>
            <p>
              {restaurant.cuisine} · {restaurant.city}
            </p>
            {restaurant.city !== deliveryCity ? (
              <p>View only · No delivery to {deliveryCity}</p>
            ) : (
              !!dishes.length && (
                <span className="place-time">
                  <Clock3 size={15} /> From {Math.min(...dishes.map((d) => d.eta_minutes))} min
                </span>
              )
            )}
          </div>
          {dishes.length > 0 && <Photo name={dishes[0]!.name} />}
        </div>
        <h2>Menu · {matches.length}</h2>
        {Object.keys(dishes[0]?.limits ?? {}).length > 0 && (
          <p className="menu-filter-note">Showing dishes that match your search filters.</p>
        )}
        <div className="places-tools">
          <SearchBox label="Search this menu" value={query} change={setQuery} />
          <select value={sort} aria-label="Sort dishes" onChange={(e) => setSort(e.target.value)}>
            <option value="recommended">Top rated</option>
            <option value="price">Lowest price</option>
          </select>
        </div>
        {matches.length ? (
          cards(matches)
        ) : (
          <p className="empty-results">
            {dishes.length
              ? "No dishes match your search."
              : "No dishes here match your food preferences."}
          </p>
        )}
      </div>
    </div>
  );
}
