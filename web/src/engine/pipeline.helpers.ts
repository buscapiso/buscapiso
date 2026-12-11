import { SOURCES } from './sources';
import { Geocoder } from './geocode';
import type { Derived, FetchPage, StoredListing } from './model';
import type { Deps, PipelineStore, SearchEvent } from './pipeline';
import { parseProfile } from './profiles';
import { fixture } from './testing';

export function memoryStore() {
  const listings = new Map<string, StoredListing>();
  const derived = new Map<string, Derived>();
  const store: PipelineStore = {
    discarded: async () => new Set(),
    listings: async (city) => [...listings.values()].filter((l) => l.city === city).map((l) => structuredClone(l)),
    saveListings: async (ls) => { for (const l of ls) listings.set(l.id, structuredClone(l)); },
    saveDerived: async (ds) => { for (const d of ds) derived.set(d.id, d); },
  };
  return { store, listings, derived };
}

const PAGES: [RegExp, string][] = [
  [/idealista\.com\/alquiler-habitacion/, 'idealista_listado.html'],
  [/idealista\.com\/inmueble/, 'idealista_ficha.html'],
  [/fotocasa\.es\/es\/compartir/, 'fotocasa_listado.html'],
  [/roomgo\.es/, 'roomgo_listado.html'],
];

export function extension(opts: { block?: string; calls?: string[] } = {}): FetchPage {
  return async (req, onNeedsUser) => {
    opts.calls?.push(req.url);
    if (req.portal === opts.block) { onNeedsUser?.(); return { ok: false, reason: 'timeout' }; }
    const hit = PAGES.find(([re]) => re.test(req.url));
    // Segunda pagina y siguientes: vacias, para que la paginacion pare.
    if (!hit || /pagina-[2-9]|\/l\/[2-9]|page=[2-9]/.test(req.url)) return { ok: true, html: '<html>' + ' '.repeat(30000) + '</html>', finalUrl: req.url, via: 'fetch' };
    return { ok: true, html: fixture(hit[1]), finalUrl: req.url, via: 'fetch' };
  };
}

export function deps(over: Partial<Deps> = {}) {
  const mem = memoryStore();
  const geoStore = new Map();
  const d: Deps = {
    fetchPage: extension(),
    fetchDirect: async (url, form) => fixture(form ? 'depisoenpiso_alojamiento.json' : 'depisoenpiso_places.json'),
    store: mem.store,
    travel: null,
    geocoder: new Geocoder({ get: async (q) => geoStore.get(q), put: async (q, v) => { geoStore.set(q, v); } },
      async () => [{ lat: '41.39', lon: '2.16' }], async () => {}, () => 0),
    ai: null,
    aiCache: { get: async () => undefined, put: async () => {} },
    now: () => new Date('2026-10-09T10:00:00Z'),
    sleep: async () => {},
    random: () => 0.5,
    ...over,
  };
  return { d, mem };
}
export const collect = () => { const events: SearchEvent[] = []; return { events, emit: (kind: SearchEvent['kind'], message: string, data = {}) => { events.push({ kind, message, data }); } }; };
// Los portales con fixtures de pagina entera; los nuevos tienen sus pruebas en sources/.
export const profile = (o = {}) => parseProfile({ name: 'T', household: { gender: 'any', no_live_in_owner: false }, budget: { ideal_total: 500, max_total: 900 },
  crawl: { max_pages: 2, details_to_read: 3 }, sources: ['idealista', 'fotocasa', 'roomgo', 'depisoenpiso'],
  flat_sources: ['idealista', 'fotocasa', 'habitaclia'], known_sources: Object.keys(SOURCES), ...o });
