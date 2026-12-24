/**
 * Every US golf course we know of, from open map data (Overture Maps and
 * OpenStreetMap). One static file, fetched the first time someone searches for
 * a course or opens the map, so the rest of the app never pays for it.
 *
 * We own this copy, unlike Google Places results, which may not be shown on a
 * non-Google map. Rebuild it with scripts/build_course_directory.py.
 */
export interface DirectoryCourse {
  id: string;
  name: string;
  /** "Olathe, KS" or "near Olathe, KS" */
  place: string;
  lat: number;
  lng: number;
}

type Row = [id: string, name: string, city: string, state: string, lat: number, lng: number];

let loading: Promise<DirectoryCourse[]> | null = null;

export function loadCourses(): Promise<DirectoryCourse[]> {
  loading ??= fetch('/courses-us.json')
    .then((r) => {
      if (!r.ok) throw new Error(`course list: ${r.status}`);
      return r.json() as Promise<Row[]>;
    })
    .then((rows) =>
      rows.map(([id, name, city, state, lat, lng]) => ({
        id,
        name,
        place: [city, state].filter(Boolean).join(', '),
        lat,
        lng,
      })),
    )
    .catch((e) => {
      loading = null; // let the next attempt retry
      throw e;
    });
  return loading;
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '');

/** Courses whose name or town holds every word typed, nearest first. */
export function searchCourses(
  courses: DirectoryCourse[],
  text: string,
  near: { lat: number; lng: number },
  max = 8,
): DirectoryCourse[] {
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const squash = Math.cos((near.lat * Math.PI) / 180);
  const dist = (c: DirectoryCourse) =>
    (c.lat - near.lat) ** 2 + ((c.lng - near.lng) * squash) ** 2;
  return courses
    .filter((c) => {
      const hay = plain(`${c.name} ${c.place}`);
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => dist(a) - dist(b))
    .slice(0, max);
}
