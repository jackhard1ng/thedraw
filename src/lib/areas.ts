/**
 * Metro areas — where in town someone is actually willing to drive. A KC metro
 * "market" is 60 miles wide; downtown and Blue Springs are different golf
 * worlds. The draw only groups players whose listed areas overlap (empty list
 * = anywhere), and the profile picker writes users.areas directly.
 *
 * Keyed by market so new cities just add a block.
 */
export interface Area {
  id: string;
  label: string;
  hint: string;
  /** Rough middle of the area, used to place a course in it. */
  lat: number;
  lng: number;
}

export const AREAS_BY_MARKET: Record<string, Area[]> = {
  kc: [
    { id: 'downtown', label: 'Downtown / Midtown', hint: 'Swope, Minor Park, Hillcrest', lat: 39.00, lng: -94.56 },
    { id: 'northland', label: 'Northland', hint: 'Liberty, Gladstone, Shoal Creek, Staley Farms', lat: 39.24, lng: -94.52 },
    { id: 'east', label: 'East metro', hint: 'Blue Springs, Adams Pointe, Winterstone', lat: 39.05, lng: -94.34 },
    { id: 'south', label: 'South KC / Lee’s Summit', hint: 'Longview Lake, Fred Arbanas', lat: 38.90, lng: -94.40 },
    { id: 'joco', label: 'Johnson County', hint: 'Overland Park, Olathe, Lenexa, Heritage Park', lat: 38.90, lng: -94.73 },
    { id: 'kck', label: 'KCK / Wyandotte', hint: 'Dub’s Dread, Sunflower Hills, Painted Hills', lat: 39.11, lng: -94.78 },
  ],
};

export function areasFor(marketId: string): Area[] {
  return AREAS_BY_MARKET[marketId] ?? [];
}

export function areaLabel(marketId: string, id: string): string {
  return areasFor(marketId).find((a) => a.id === id)?.label ?? id;
}

/** The area a course falls in: the nearest one, or null when it's well out of town. */
export function areaAt(marketId: string, at: { lat: number; lng: number }): string | null {
  const squash = Math.cos((at.lat * Math.PI) / 180);
  let best: { id: string; miles: number } | null = null;
  for (const a of areasFor(marketId)) {
    const miles = 69 * Math.hypot(a.lat - at.lat, (a.lng - at.lng) * squash);
    if (!best || miles < best.miles) best = { id: a.id, miles };
  }
  return best && best.miles <= 25 ? best.id : null;
}
