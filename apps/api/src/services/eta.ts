type Location = { lat: number; lng: number };

const radians = (degrees: number) => degrees * Math.PI / 180;

export function distanceKm(from: Location, to: Location) {
  const latitude = radians(to.lat - from.lat);
  const longitude = radians(to.lng - from.lng);
  const a = Math.sin(latitude / 2) ** 2
    + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(longitude / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function travelMinutes(from: Location, to: Location) {
  return Math.ceil(distanceKm(from, to) * 3) + 5;
}

export function estimateEta(from: Location, to: Location, items: { prep_minutes: number }[]) {
  if (!items.length) return null;
  const longestPrep = items.reduce((max, item) => Math.max(max, item.prep_minutes), 0);
  return longestPrep + travelMinutes(from, to);
}
