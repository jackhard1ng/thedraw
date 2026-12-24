/** Cities The Draw runs in. A new city starts as a new entry here. */
export interface City {
  name: string;
  /** Where the map opens: downtown. */
  center: { lat: number; lng: number };
}

const CITIES: Record<string, City> = {
  kc: { name: 'Kansas City', center: { lat: 39.0997, lng: -94.5786 } },
};

export function cityFor(marketId: string | null | undefined): City {
  return CITIES[marketId ?? 'kc'] ?? CITIES.kc;
}
