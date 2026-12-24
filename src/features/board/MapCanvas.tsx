/**
 * The map itself: streets from OpenFreeMap (free, no key), a small dot for
 * every course, and a numbered pin where there's something to join. Loaded
 * only when someone opens the map.
 */
import { useEffect, useRef, useState } from 'react';
import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { DirectoryCourse } from '@/lib/courseDirectory';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
/** Pins still work on a plain background if the free map host is down. */
const PLAIN: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#DDECF7' } }],
};
const CREDIT =
  'Courses: <a href="https://overturemaps.org" target="_blank" rel="noreferrer">Overture Maps</a>, © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>';

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}
export interface Pin {
  course: DirectoryCourse;
  count: number;
}

const VIEW_KEY = 'thedraw.mapView';

function savedView(): { center: [number, number]; zoom: number } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? 'null');
    return v && Array.isArray(v.center) ? v : null;
  } catch {
    return null;
  }
}

async function loadStyle(): Promise<{ style: StyleSpecification; ok: boolean }> {
  try {
    const r = await fetch(STYLE_URL, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(String(r.status));
    return { style: (await r.json()) as StyleSpecification, ok: true };
  } catch {
    return { style: PLAIN, ok: false };
  }
}

export default function MapCanvas({
  center,
  courses,
  pins,
  selectedId,
  onSelect,
  onMove,
}: {
  center: { lat: number; lng: number };
  courses: DirectoryCourse[];
  pins: Pin[];
  selectedId: string | null;
  onSelect: (courseId: string | null) => void;
  onMove: (b: Bounds) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [streets, setStreets] = useState(true);
  const [unsupported, setUnsupported] = useState(false);
  // The map outlives renders, so its listeners read the latest callbacks here.
  const cb = useRef({ onSelect, onMove });
  cb.current = { onSelect, onMove };
  const start = useRef(center);

  useEffect(() => {
    let live = true;
    let m: maplibregl.Map | null = null;
    loadStyle().then(({ style, ok }) => {
      if (!live || !box.current) return;
      setStreets(ok);
      const view = savedView();
      try {
        m = new maplibregl.Map({
        container: box.current,
        style,
        center: view?.center ?? [start.current.lng, start.current.lat],
        zoom: view?.zoom ?? 9.3,
        minZoom: 3,
        attributionControl: { compact: true, customAttribution: CREDIT },
        dragRotate: false,
        pitchWithRotate: false,
        });
      } catch {
        setUnsupported(true); // no WebGL in this browser
        return;
      }
      m.touchZoomRotate.disableRotation();
      m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      m.addControl(new maplibregl.GeolocateControl({ fitBoundsOptions: { maxZoom: 10.5 } }), 'top-right');
      const report = () => {
        const b = m!.getBounds();
        cb.current.onMove({
          west: b.getWest(),
          south: b.getSouth(),
          east: b.getEast(),
          north: b.getNorth(),
        });
        const c = m!.getCenter();
        try {
          sessionStorage.setItem(VIEW_KEY, JSON.stringify({ center: [c.lng, c.lat], zoom: m!.getZoom() }));
        } catch {
          /* storage blocked: the map opens downtown next time */
        }
      };
      m.on('moveend', report);
      m.on('load', () => {
        if (!live) return;
        // Start the credits folded behind their (i) button; open, they cover courses.
        box.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
        report();
        setMap(m);
      });
    });
    return () => {
      live = false;
      m?.remove();
      setMap(null);
    };
  }, []);

  // Every course, as a quiet dot. Tapping one names it.
  useEffect(() => {
    if (!map) return;
    map.addSource('courses', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: courses.map((c) => ({
          type: 'Feature',
          properties: { id: c.id },
          geometry: { type: 'Point', coordinates: [c.lng, c.lat] },
        })),
      },
    });
    map.addLayer({
      id: 'courses',
      type: 'circle',
      source: 'courses',
      paint: {
        'circle-color': '#14264F',
        'circle-opacity': 0.55,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 1, 8, 3, 12, 7],
      },
    });
    const click = (e: maplibregl.MapMouseEvent) => {
      const r = 14; // a dot is far smaller than a thumb
      const near = map.queryRenderedFeatures(
        [
          [e.point.x - r, e.point.y - r],
          [e.point.x + r, e.point.y + r],
        ],
        { layers: ['courses'] },
      );
      const gap = (f: (typeof near)[number]) => {
        const p = map.project((f.geometry as GeoJSON.Point).coordinates as [number, number]);
        return Math.hypot(p.x - e.point.x, p.y - e.point.y);
      };
      near.sort((a, b) => gap(a) - gap(b));
      cb.current.onSelect((near[0]?.properties?.id as string | undefined) ?? null);
    };
    map.on('click', click);
    return () => {
      map.off('click', click);
      // On unmount the map is already gone, and its layers with it.
      if (map.style && map.getLayer('courses')) {
        map.removeLayer('courses');
        map.removeSource('courses');
      }
    };
  }, [map, courses]);

  useEffect(() => {
    if (!map) return;
    const markers = pins.map(({ course, count }) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = String(count);
      el.setAttribute('aria-label', `${course.name}: ${count} to join`);
      const on = course.id === selectedId;
      el.className = `flex h-9 min-w-9 items-center justify-center rounded-full border-2 px-2 font-display text-base font-semibold shadow-lg ${
        on ? 'border-ink bg-white text-ink' : 'border-white bg-ink text-white'
      }`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        cb.current.onSelect(course.id);
      });
      return new maplibregl.Marker({ element: el }).setLngLat([course.lng, course.lat]).addTo(map);
    });
    return () => markers.forEach((k) => k.remove());
  }, [map, pins, selectedId]);

  if (unsupported) {
    return <p className="text-sm text-ink-soft">This browser can't show the map. The list view has every round.</p>;
  }
  return (
    <div className="relative">
      <div ref={box} className="h-[52dvh] min-h-72 w-full overflow-hidden rounded-md border border-rule-strong" />
      {!streets && (
        <p className="mt-1 text-xs text-ink-soft">Streets didn't load, but the courses are in the right spots.</p>
      )}
    </div>
  );
}
