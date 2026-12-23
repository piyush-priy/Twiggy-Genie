import { Clock3, Heart, Plus, Star, Utensils } from "lucide-react";
import { photoIndex, type Dish } from "@/lib/menu";

// Each row matches the order of the photos in the two 4-by-4 image grids.
const photos = [
  [
    "Dabeli",
    "Vada Pav",
    "Bhel Puri",
    "Chicken Kathi Roll",
    "Rasmalai",
    "Fruit Custard",
    "Peanut Chikki",
    "Chocolate Brownie",
    "Jeera Rice",
    "Chole Bhature",
    "Dal Makhani",
    "Aloo Paratha",
    "Rogan Josh",
    "Butter Chicken",
    "Veg Thali",
    "Paneer Tikka Salad",
  ],
  [
    "Chettinad Chicken",
    "Rava Upma",
    "Medu Vada",
    "Lemon Rice",
    "Veg Manchurian",
    "Kung Pao Chicken",
    "Schezwan Fried Rice",
    "Egg Fried Rice",
    "Sprouts Chaat",
    "Millet Khichdi",
    "Grilled Chicken Bowl",
    "Quinoa Salad",
    "Fish Fry",
    "Crab Masala",
    "Prawn Curry",
    "Egg Biryani",
  ],
];

export function Photo({ name }: { name: string }) {
  const base = name.split(" (")[0]!;
  const grid = photos.findIndex((names) => names.includes(base));
  const index = grid < 0 ? photoIndex(name) : photos[grid]!.indexOf(base);
  if (index < 0)
    return (
      <div className="photo fallback">
        <Utensils size={32} />
      </div>
    );
  const columns = grid < 0 ? 3 : 4;
  const step = 100 / (columns - 1);
  return (
    <div
      className={grid < 0 ? "photo" : "photo atlas" + grid}
      style={{
        backgroundPosition: (index % columns) * step + "% " + Math.floor(index / columns) * step + "%",
      }}
    />
  );
}

export function Marker({ dish }: { dish: Dish }) {
  return <span className={"marker " + dish.veg_type} aria-label={dish.veg_type} title={dish.veg_type} />;
}

type Props = {
  city?: string;
  dishes: Dish[];
  saved: string[];
  select: (dish: Dish) => void;
  toggle: (dish: Dish) => void;
  add: (dish: Dish) => void;
  visit?: (id: string, filters?: Dish["limits"]) => void;
  busy: boolean;
};

export function Dishes({ dishes, saved, toggle, add, select, busy, visit, city }: Props) {
  return (
    <div className="dishes">
      {dishes.map((dish) => (
        <article className="dish" key={dish.id}>
          <button className="dish-info" onClick={() => select(dish)}>
            <Photo name={dish.name} />
            <div className="dish-text">
              <strong title={dish.name}>
                <Marker dish={dish} />
                <span>{dish.name.replace(/ \(Regular\)$/, "")}</span>
              </strong>
              <div className="meta">
                <Star size={14} fill="currentColor" />
                {dish.rating.toFixed(1)}
                <b>·</b>
                {dish.restaurantCity === city ? (
                  <>
                    <Clock3 size={14} />
                    {dish.eta_minutes} min
                  </>
                ) : (
                  (dish.restaurantCity ?? "Open menu")
                )}
              </div>
            </div>
          </button>
          {visit && (
            <button
              className="dish-restaurant"
              disabled={busy}
              onClick={() => visit(dish.restaurantId, dish.limits)}
              aria-label={"View menu at " + dish.restaurant}
            >
              {dish.restaurant}
            </button>
          )}
          <button
            className="heart"
            aria-label={"Save " + dish.name}
            aria-pressed={saved.includes(dish.id)}
            onClick={() => toggle(dish)}
          >
            <Heart size={17} fill={saved.includes(dish.id) ? "currentColor" : "none"} />
          </button>
          <div className="price">
            <strong>₹{dish.price}</strong>
            {dish.restaurantCity !== city ? (
              <small className="view-only">View only</small>
            ) : (
              <button
                className="add"
                aria-label={"Add " + dish.name}
                onClick={() => add(dish)}
                disabled={busy}
              >
                <Plus size={19} />
              </button>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}
