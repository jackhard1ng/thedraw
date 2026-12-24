/**
 * Every US golf course we know of, from open map data (Overture Maps and
 * OpenStreetMap). One static file, fetched the first time someone searches for
 * a course or opens the map, so the rest of the app never pays for it.
 *
 * We own this copy, unlike Google Places results, which may not be shown on a
 * non-Google map. Rebuild it with scripts/build_course_directory.py.
 */
/** Semi-private sells memberships, but anyone can book, so it plays like a public course. */
export type Access = 'public' | 'semiPrivate' | 'private';

export interface DirectoryCourse {
  id: string;
  name: string;
  /** "Olathe, KS" or "near Olathe, KS" */
  place: string;
  lat: number;
  lng: number;
  /** Only for courses we've checked, which is the Kansas City area so far. */
  access: Access | null;
}

type Row = [id: string, name: string, city: string, state: string, lat: number, lng: number, access?: Access];

let loading: Promise<DirectoryCourse[]> | null = null;

export function loadCourses(): Promise<DirectoryCourse[]> {
  loading ??= fetch('/courses-us.json')
    .then((r) => {
      if (!r.ok) throw new Error(`course list: ${r.status}`);
      return r.json() as Promise<Row[]>;
    })
    .then((rows) =>
      rows.map(([id, name, city, state, lat, lng, access]) => ({
        id,
        name,
        place: [city, state].filter(Boolean).join(', '),
        lat,
        lng,
        access: access ?? null,
      })),
    )
    .catch((e) => {
      loading = null; // let the next attempt retry
      throw e;
    });
  return loading;
}

/** [name, yards, rating, slope, par] */
export type RatedTee = [string, number, number, number, number];
/** Pars and hole handicaps come together or not at all. */
export interface Scorecard {
  pars?: number[];
  hcp?: number[];
  tees?: RatedTee[];
  women?: RatedTee[];
}

let loadingCards: Promise<Record<string, Scorecard>> | null = null;

/** Scorecards for the courses we've checked. Built by scripts/build_kc_scorecards.py. */
export function loadScorecards(): Promise<Record<string, Scorecard>> {
  loadingCards ??= fetch('/scorecards-kc.json')
    .then((r) => {
      if (!r.ok) throw new Error(`scorecards: ${r.status}`);
      return r.json() as Promise<{ courses: Record<string, Scorecard> }>;
    })
    .then((d) => d.courses)
    .catch((e) => {
      loadingCards = null;
      throw e;
    });
  return loadingCards;
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '');

type Spot = { lat: number; lng: number };

export function milesBetween(a: Spot, b: Spot): number {
  const squash = Math.cos((b.lat * Math.PI) / 180);
  return 69 * Math.hypot(a.lat - b.lat, (a.lng - b.lng) * squash);
}

/** Every word typed is in the course's name or town. */
export function matches(c: DirectoryCourse, text: string): boolean {
  const hay = plain(`${c.name} ${c.place}`);
  return plain(text).split(/\s+/).every((w) => hay.includes(w));
}

/** Courses matching what's typed, or the ones close by when nothing is. Public ones first, then nearest. */
export function searchCourses(courses: DirectoryCourse[], text: string, near: Spot, max = 8): DirectoryCourse[] {
  const typed = plain(text).trim() !== '';
  const last = (c: DirectoryCourse) => (c.access === 'private' ? 1 : 0);
  return courses
    .filter((c) => (typed ? matches(c, text) : !!c.access && c.access !== 'private'))
    .map((c) => ({ c, miles: milesBetween(c, near) }))
    // A private club near you still beats a course three states away.
    .sort((a, b) => Number(a.miles > 60) - Number(b.miles > 60) || last(a.c) - last(b.c) || a.miles - b.miles)
    .slice(0, max)
    .map(({ c }) => c);
}
