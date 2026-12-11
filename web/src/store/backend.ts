// El "servidor" de buscapiso, dentro del navegador. Atiende las mismas rutas
// /api/... que servia FastAPI en la app de escritorio, sobre IndexedDB, para
// que la interfaz no cambie de contrato.
import type { ContactCase, Lang } from '../engine/ai/contact';
import { suggestProfile } from '../engine/ai/extract';
import { AIError, ClaudeProvider, listModels, OpenAICompatProvider, type AIProvider } from '../engine/ai/providers';
import { discoverCity, discoverMissing, DiscoveryError, type Discovered } from '../engine/cities/discover';
import { sameName } from '../engine/cities/names';
import { CITIES, upgradeCity, type City } from '../engine/coverage';
import { Geocoder, type CityCandidate } from '../engine/geocode';
import { emptyDerived, STATUSES, totalCost, type Derived, type FetchPage, type Status, type StoredListing,
  type UserState } from '../engine/model';
import { mergeHealth, type HealthMap, type PortalRun } from '../engine/health';
import { DEFAULT_SERVER, randomTopic, send as ntfySend, notifyNew } from '../engine/notify';
import { readFullListing, rescore, runSearch, type Deps, type SearchEvent } from '../engine/pipeline';
import { defaultProfile, flatSources, parseProfile, roomSources, searchProfile, type SearchProfile } from '../engine/profiles';
import { SOURCES } from '../engine/sources';
import { CachedProvider, estimateTrip, GoogleProvider, stopCoverage, TRANSITOUS_URL, TransitousProvider, TravelError, type Route,
  type TravelProvider } from '../engine/travel';
import { setting, type Db } from './db';
import type { ImportPreview } from './transfer';

export class HttpError extends Error {
  constructor(public status: number, public detail: string) { super(detail); }
}

const HIDDEN: Status[] = ['hidden', 'discarded'];
/** Estados que "Enviado" adelanta a contacted; los demas ya van mas lejos. */
const BEFORE_CONTACT: Status[] = ['new', 'liked', 'hidden'];
interface QueueItem { id: string; text: string; source: '' | 'ai' | 'template' | 'chat' | 'edited'; sent_at: string | null }
const GENDERS = ['female_only', 'male_only', 'mixed', 'any'];

export interface BackendDeps {
  db: Db;
  /** La extension, si esta instalada (se pregunta en cada busqueda). */
  fetchPage: () => FetchPage | null;
  fetchDirect?: Deps['fetchDirect'];
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Para los tests: fetch de geocodificacion, trayectos e IA. */
  geoGet?: (url: string) => Promise<unknown>;
  travelFactory?: (s: TravelConfig) => TravelProvider | null;
  aiFactory?: (s: AIConfig, key: string) => AIProvider | null;
  locks?: LockManager | null;
  /** Antes de buscar (volver a mirar si hay extension) y al parar (cerrar sus pestañas). */
  beforeSearch?: () => Promise<unknown>;
  onStop?: () => Promise<unknown>;
}
interface TravelConfig { provider: 'transitous' | 'google'; motisUrl: string; googleKey: string }
interface AIConfig { provider: 'none' | 'anthropic' | 'openai_compat'; model: string; baseUrl: string }

const defaultFetchDirect: Deps['fetchDirect'] = async (url, i) => {
  const init: RequestInit = { method: i?.method ?? (i?.form || i?.json !== undefined ? 'POST' : 'GET'), headers: { ...i?.headers } };
  if (i?.form) init.body = new URLSearchParams(i.form);
  else if (i?.json !== undefined) {
    init.body = JSON.stringify(i.json);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
};

export function createBackend(deps: BackendDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const geoCache = {
    get: (q: string) => db.get<{ lat: number | null; lon: number | null }>('geoCache', q),
    put: (q: string, v: { lat: number | null; lon: number | null }) => db.put('geoCache', v, q),
  };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const geocoder = new Geocoder(geoCache, deps.geoGet, sleep);
  const aiCache = {
    get: (k: string) => db.get<never>('aiCache', k), put: (k: string, f: unknown) => db.put('aiCache', f, k),
    getMany: (ks: string[]) => db.getMany<never>('aiCache', ks),
    putMany: (es: [string, never][]) => db.putEntries('aiCache', es),
  };
  const travelCache = {
    get: (k: string) => db.get<never>('travelCache', k), put: (k: string, v: unknown) => db.put('travelCache', v, k),
    getMany: (ks: string[]) => db.getMany<never>('travelCache', ks),
    putMany: (es: [string, never][]) => db.putEntries('travelCache', es),
  };

  // --- ajustes -----------------------------------------------------------
  const get = <T>(k: string, d: T) => setting(db, k, d);
  const set = (k: string, v: unknown) => db.put('settings', v, k);

  async function travelConfig(): Promise<TravelConfig> {
    return { provider: await get('travel_provider', 'transitous' as const), motisUrl: await get('motis_url', TRANSITOUS_URL),
      googleKey: await get('google_key', '') };
  }
  function makeTravel(c: TravelConfig): TravelProvider | null {
    if (deps.travelFactory) return deps.travelFactory(c);
    if (c.provider === 'google') return c.googleKey ? new GoogleProvider(c.googleKey) : null;
    return new TransitousProvider(c.motisUrl || TRANSITOUS_URL, undefined, undefined, travelCache);
  }
  async function travel(cached = true): Promise<TravelProvider | null> {
    const p = makeTravel(await travelConfig());
    return p && cached ? new CachedProvider(p, travelCache) : p;
  }
  async function aiConfig(): Promise<AIConfig> {
    return { provider: await get('ai_provider', 'none' as const), model: await get('ai_model', ''), baseUrl: await get('ai_base_url', '') };
  }
  async function ai(required = false): Promise<AIProvider | null> {
    const c = await aiConfig();
    const key = await get(`ai_key:${c.provider}`, '');
    const fail = (m: string) => { if (required) throw new HttpError(422, m); return null; };
    if (c.provider === 'none') return fail('Set up an AI provider in the settings first');
    if (deps.aiFactory) return deps.aiFactory(c, key);
    if (c.provider === 'anthropic') return key ? new ClaudeProvider(key, c.model || 'claude-opus-5-5') : fail('AI: Claude needs an API key in the settings');
    if (!c.model) return fail('AI: Choose a model in Settings → AI (Load models), then test it');
    if (!c.baseUrl) return fail('AI: choose a provider again in Settings → AI');
    const local = /^http:\/\/(localhost|127\.0\.0\.1)/.test(c.baseUrl);
    if (!key && !local) return fail('AI: this provider needs an API key in the settings');
    return new OpenAICompatProvider(key, c.baseUrl, c.model);
  }

  // --- ciudades ------------------------------------------------------------
  async function cityOf(key: string): Promise<City | null> {
    if (CITIES[key]) return CITIES[key];
    const saved = await db.get<City>('cities', key);
    return saved ? upgradeCity(saved) : null;
  }
  async function activeCity(): Promise<City> {
    const p = await activeProfile();
    const c = await cityOf(p.city);
    if (!c) throw new HttpError(409, `The city of this profile (${p.city}) is not set up here: choose it again in Settings → Search`);
    return c;
  }
  const citySummary = (c: City) => ({ city: c.city, name: c.name, province: c.province, center: c.center,
    areas: c.areas.length, portals: c.portals });

  // Que parte de la ciudad cubren los horarios de Transitous: se mide al
  // preparar la ciudad (y, para las de antes, la primera vez que se miran).
  type Coverage = { share: number; provider: string; at: string };
  const coverageKey = (c: City) => `transit_coverage:${c.city}`;
  const savedCoverage = (c: City) => get<Coverage | null>(coverageKey(c), null);
  async function measureCoverage(c: City): Promise<Coverage | null> {
    const p = makeTravel(await travelConfig());
    if (!(p instanceof TransitousProvider)) return null;
    const stops = await p.reachingStops({ name: c.name, lat: c.center[0], lon: c.center[1], mode: 'transit',
      depart_at: '08:30', max_minutes: null, minute_weight: 1 });
    const r = { share: Math.round(stopCoverage(stops, c.center, c.box) * 100) / 100, provider: p.name, at: now().toISOString() };
    await set(coverageKey(c), r);
    return r;
  }
  async function coverageOf(c: City): Promise<Coverage | null> {
    const saved = await savedCoverage(c);
    const fresh = saved && Date.now() - Date.parse(saved.at) < 7 * 86_400_000;
    return fresh ? saved : measureCoverage(c).catch(() => saved);
  }
  // Descubrir una ciudad tarda un minuto: corre aparte y la pantalla pregunta.
  const discovery = { running: false, log: [] as string[], result: null as null | { city: ReturnType<typeof citySummary> & { transit: Coverage | null };
    notes: Discovered['notes'] }, error: null as string | null, abort: null as AbortController | null };

  async function startDiscovery(c: CityCandidate) {
    if (discovery.running) throw new HttpError(409, 'A city is already being set up');
    if (run.running) throw new HttpError(409, 'Wait for the search to finish');
    for (const [key, built] of Object.entries(CITIES)) {
      if (sameName(built.name, c.name) && sameName(built.province, c.province)) {
        Object.assign(discovery, { running: false, log: [`${built.name} is built in`], error: null,
          result: { city: citySummary(CITIES[key]), notes: [] } });
        return { running: false };
      }
    }
    await deps.beforeSearch?.().catch(() => {});
    const page = deps.fetchPage();
    if (!page) throw new HttpError(409, 'Setting up a new city needs the buscapiso extension, on a computer');
    Object.assign(discovery, { running: true, log: [], result: null, error: null, abort: new AbortController() });
    void (async () => {
      try {
        const found = await discoverCity(c, { fetchPage: page, fetchDirect: (u, i) => (deps.fetchDirect ?? defaultFetchDirect)(u, i),
          geocode: (q) => geocoder.geocode(q), log: (m) => discovery.log.push(m), signal: discovery.abort!.signal });
        await db.put('cities', found.city);
        discovery.log.push('Checking public transport timetables...');
        const transit = await measureCoverage(found.city).catch(() => null);
        discovery.result = { city: { ...citySummary(found.city), transit }, notes: found.notes };
      } catch (e) {
        discovery.error = e instanceof DiscoveryError ? e.message : `Could not set up the city: ${(e as Error).message}`;
      } finally {
        discovery.running = false;
        await deps.onStop?.().catch(() => {});
      }
    })();
    return { running: true };
  }

  // --- perfiles ------------------------------------------------------------
  async function activeProfile(): Promise<SearchProfile> {
    const name = await get<string | null>('active_profile', null);
    const p = name ? await db.get<SearchProfile>('profiles', name) : undefined;
    if (p) return withOldAboutMe(parseProfile(p));
    const all = await db.all<SearchProfile>('profiles');
    const chosen = all[0] ? parseProfile(all[0]) : defaultProfile('Default');
    if (!all[0]) await db.put('profiles', chosen);
    await set('active_profile', chosen.name);
    return withOldAboutMe(chosen);
  }
  /** "About you" de Ajustes → IA era otro campo; ahora es la descripcion del
   * perfil. Se pasa una vez y se borra. */
  async function withOldAboutMe(p: SearchProfile): Promise<SearchProfile> {
    const old = await get('ai_about_me', '');
    if (!old) return p;
    if (!p.description) {
      p.description = old;
      await db.put('profiles', p);
    }
    await db.delete('settings', 'ai_about_me');
    return p;
  }
  async function profileList() {
    const active = (await activeProfile()).name;
    return (await db.all<SearchProfile>('profiles')).map((p) => ({ name: p.name, active: p.name === active }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // --- anuncios ------------------------------------------------------------
  async function state(id: string): Promise<UserState> {
    return (await db.get<UserState>('userState', id)) ?? { id, status: 'new', note: '', history: [] };
  }
  function toApi(l: StoredListing, d: Derived | undefined, u: UserState) {
    const dd = d ?? emptyDerived(l.id);
    const shown = dd.group === 'rejected' ? 'accepted' : dd.group;
    return {
      id: l.id, portal: l.source, url: /^https?:\/\//i.test(l.url) ? l.url : '', type: l.type, title: l.title,
      price: l.price, expenses: l.expenses, total_cost: totalCost(l), neighbourhood: l.neighbourhood,
      municipality: l.municipality, lat: l.lat, lon: l.lon, approximate_location: l.approximateLocation,
      photo: /^https?:\/\//i.test(l.photo) ? l.photo : '', description: l.description,
      travel: dd.travel, routes: dd.routes, travel_source: dd.travelSource,
      summary: dd.summary, pros: dd.pros, cons: dd.cons, red_flags: dd.redFlags,
      wishes_met: dd.wishesMet ?? [], wishes_missed: dd.wishesMissed ?? [], ask: dd.ask ?? [],
      ai_facts: dd.aiFacts ?? [], ai_note: dd.aiNote ?? '', detail_read: l.detailRead,
      price_context: dd.priceContext ?? null, scam_signals: dd.scamSignals ?? [],
      score: dd.score, reasons: dd.group === 'rejected' ? [`no longer fits: ${dd.rejectReason}`] : dd.reasons,
      gender: l.gender, gender_confirmed: l.genderConfirmed, roommates: l.roommates, bedrooms: l.bedrooms,
      surface_m2: l.surfaceM2, bathrooms: l.bathrooms, floor: l.floor, elevator: l.elevator, furnished: l.furnished,
      available_from: l.availableFrom, published: l.publishedText, also_on: dd.alsoOn,
      status: u.status, note: u.note, group: shown, first_seen: l.firstSeen, last_seen: l.lastSeen,
      missing_since: l.missingSince ?? null, price_change: l.priceHistory?.at(-1) ?? null,
    };
  }
  async function detail(id: string) {
    const l = await db.get<StoredListing>('listings', id);
    if (!l) throw new HttpError(404, `no listing ${id}`);
    const u = await state(id);
    return { ...toApi(l, await db.get<Derived>('derived', id), u), history: u.history };
  }
  async function listListings(statuses: string[], group: string | null) {
    const p = await activeProfile();
    const [ls, ds, us] = await Promise.all([db.byCity<StoredListing>(p.city), db.all<Derived>('derived'), db.all<UserState>('userState')]);
    const dm = new Map(ds.map((d) => [d.id, d])), um = new Map(us.map((u) => [u.id, u]));
    return ls.map((l) => toApi(l, dm.get(l.id), um.get(l.id) ?? { id: l.id, status: 'new', note: '', history: [] }))
      // Lo descartado por los criterios no se enseña, salvo que la usuaria lo
      // haya tocado. Los del otro tipo si: la pantalla los separa y los cuenta.
      .filter((x) => (dm.get(x.id)?.group ?? 'rejected') !== 'rejected' || x.status !== 'new' || x.type !== p.listing_type)
      .filter((x) => !statuses.length || statuses.includes(x.status))
      .filter((x) => !group || x.group === group)
      .sort((a, b) => b.score - a.score || b.first_seen.localeCompare(a.first_seen));
  }
  // --- cola de contacto ---------------------------------------------------------
  const queue = () => get<QueueItem[]>('contact_queue', []);
  const saveQueue = (q: QueueItem[]) => set('contact_queue', q);
  async function editItem(id: string, f: (x: QueueItem) => QueueItem) {
    const q = await queue();
    if (!q.some((x) => x.id === id)) throw new HttpError(404, `${id} is not in the contact list`);
    await saveQueue(q.map((x) => (x.id === id ? f(x) : x)));
  }
  /** Lo que el mensaje necesita saber del anuncio: lo que dice y lo que calla. */
  async function contactCase(id: string): Promise<ContactCase | null> {
    const l = await db.get<StoredListing>('listings', id);
    if (!l) return null;
    const d = (await db.get<Derived>('derived', id)) ?? emptyDerived(id);
    return { id, listing: l, facts: (d.aiFacts ?? []).map(({ label, value }) => ({ label, value })),
      ask: d.ask ?? [], travel: d.travel ?? {} };
  }
  /** Lo que la IA cuenta de ti: lo escrito para los mensajes, si no la descripcion de la busqueda. */
  async function aboutMe(): Promise<string> {
    return (await get('contact_about', '')).trim() || (await activeProfile()).description;
  }
  async function contactState() {
    const items = [];
    for (const x of await queue()) {
      const l = await db.get<StoredListing>('listings', x.id);
      if (!l) continue;
      const a = toApi(l, await db.get<Derived>('derived', x.id), await state(x.id));
      items.push({ ...x, listing: { id: a.id, title: a.title || a.neighbourhood, url: a.url, portal: a.portal,
        total_cost: a.total_cost, neighbourhood: a.neighbourhood, status: a.status, ask: a.ask } });
    }
    const visits = [];
    for (const u of (await db.all<UserState>('userState')).filter((u) => u.status === 'visit_scheduled')) {
      const l = await db.get<StoredListing>('listings', u.id);
      if (l) visits.push({ id: l.id, title: l.title || l.neighbourhood, url: /^https?:\/\//i.test(l.url) ? l.url : '',
        place: [l.address, l.neighbourhood, l.municipality].filter(Boolean).join(', ') });
    }
    return { template: await get('contact_template', ''), about: await get('contact_about', ''),
      profile_description: (await activeProfile()).description, has_ai: !!(await ai().catch(() => null)), items, visits };
  }

  async function discarded(): Promise<Set<string>> {
    return new Set((await db.all<UserState>('userState')).filter((u) => HIDDEN.includes(u.status)).map((u) => u.id));
  }

  // --- busquedas -------------------------------------------------------------
  type Summary = { accepted: number; possible: number; new: number; crawled: number };
  const run = { running: false, id: null as string | null, events: [] as SearchEvent[], summary: null as Summary | null,
    abort: null as AbortController | null };
  const listeners = new Set<(e: SearchEvent) => void>();
  const emit = (kind: SearchEvent['kind'], message: string, data: Record<string, unknown> = {}) => {
    const e = { kind, message, data };
    run.events.push(e);
    for (const f of listeners) f(e);
  };
  const store = {
    discarded,
    listings: (city: string) => db.byCity<StoredListing>(city),
    saveListings: (ls: StoredListing[]) => db.putMany('listings', ls),
    saveDerived: (ds: Derived[]) => db.putMany('derived', ds),
    recordHealth: async (run: Record<string, PortalRun>, at: string) =>
      set('portal_health', mergeHealth(await get<HealthMap>('portal_health', {}), run, at)),
  };

  /** Una ciudad descubierta antes de que existiera un portal: se le pregunta
   * a ese portal una vez, antes de buscar. */
  async function completeCity(c: City, page: FetchPage | null, signal: AbortSignal): Promise<City> {
    if (CITIES[c.city] || !page || Object.keys(SOURCES).every((id) => id in c.portals)) return c;
    const done = await discoverMissing(c, { fetchPage: page, fetchDirect: (u, i) => (deps.fetchDirect ?? defaultFetchDirect)(u, i),
      geocode: async () => null, log: () => {}, signal }).catch(() => c);
    if (done !== c) await db.put('cities', done);
    return done;
  }

  async function pipelineDeps(signal: AbortSignal): Promise<Deps> {
    const n = await notifySettings();
    const fetchPage = deps.fetchPage();
    return {
      fetchPage, fetchDirect: deps.fetchDirect ?? defaultFetchDirect, store, city: await completeCity(await activeCity(), fetchPage, signal),
      travel: await travel(), geocoder, ai: await ai().catch(() => null), aiCache, now,
      sleep, random: deps.random ?? Math.random, signal,
      notify: n.topic ? (items, kind) => notifyNew({ server: n.server, topic: n.topic, minScore: n.min_score },
        items.map(({ listing, derived }) => ({ score: derived.score, totalCost: totalCost(listing), title: listing.title,
          place: listing.neighbourhood || listing.municipality,
          firstTravel: Object.entries(derived.travel)[0] as [string, number] | undefined })), kind) : undefined,
    };
  }

  /** Vuelve a puntuar todo lo guardado de la ciudad con el perfil activo. */
  async function rescoreAll(emitTo = emit) {
    const p = await activeProfile();
    const ls = await db.byCity<StoredListing>(p.city);
    const ds = await rescore(ls, p, { travel: await travel(), ai: await ai().catch(() => null), aiCache, now }, await discarded(), emitTo);
    await db.putMany('derived', ds);
    return ds;
  }

  async function startSearch(body: { skip_details?: boolean; from_cache?: boolean }) {
    if (run.running) throw new HttpError(409, 'a search is already running');
    if (!body.from_cache) await deps.beforeSearch?.().catch(() => {});
    if (run.running) throw new HttpError(409, 'a search is already running');
    const p = await activeProfile();
    const id = `${Date.now()}`;
    Object.assign(run, { running: true, id, events: [], summary: null, abort: new AbortController() });
    const go = async () => {
      try {
        if (body.from_cache) {
          emit('stage', '1/1 Re-scoring the listings you already have...', { step: 1, total: 1 });
          const ds = await rescoreAll();
          const summary = { accepted: ds.filter((d) => d.group === 'accepted').length,
            possible: ds.filter((d) => d.group === 'possible').length, new: 0, crawled: 0 };
          run.summary = summary;
          emit('done', 'Done', summary);
        } else {
          run.summary = await runSearch(p, await pipelineDeps(run.abort!.signal), emit, { skipDetails: body.skip_details });
          await set('schedule_last_run', now().toISOString());
        }
      } catch (e) {
        if (!run.events.some((x) => x.kind === 'error')) emit('error', `The search failed: ${(e as Error).message}`);
      } finally {
        run.running = false;
      }
    };
    // Un Web Lock evita que dos pestañas busquen a la vez.
    const locks = deps.locks === undefined ? (globalThis.navigator?.locks ?? null) : deps.locks;
    if (locks) {
      const got = await new Promise<boolean>((resolve) => {
        locks.request('buscapiso-search', { ifAvailable: true }, async (lock) => {
          resolve(!!lock);
          if (lock) await go();
        });
      });
      if (!got) {
        run.running = false;
        throw new HttpError(409, 'a search is already running in another buscapiso tab');
      }
    } else void go();
    return { id };
  }

  // --- avisos y horario --------------------------------------------------------
  async function notifySettings() {
    return { server: await get('ntfy_server', DEFAULT_SERVER), topic: await get('ntfy_topic', ''),
      min_score: await get('notify_min_score', 80) };
  }
  async function schedule() {
    return { hours: await get('schedule_hours', 0), from: await get('schedule_from', '08:00'), to: await get('schedule_to', '23:00'),
      last_run: await get<string | null>('schedule_last_run', null) };
  }
  async function travelSettings() {
    const c = await travelConfig();
    return { travel_provider: c.provider, has_google_key: !!c.googleKey, motis_url: c.motisUrl };
  }
  async function aiSettings() {
    const c = await aiConfig();
    return { provider: c.provider, model: c.model, base_url: c.baseUrl,
      has_key: c.provider !== 'none' && !!(await get(`ai_key:${c.provider}`, '')) };
  }
  const http = (u: string) => /^https?:\/\//.test(u);

  // --- rutas --------------------------------------------------------------------
  type B = Record<string, any>;  // eslint-disable-line @typescript-eslint/no-explicit-any
  const routes: [string, RegExp, (m: string[], body: B, q: URLSearchParams) => Promise<unknown>][] = [
    ['GET', /^\/api\/meta$/, async () => ({ statuses: STATUSES, sources: roomSources(), flat_sources: flatSources(),
      labels: Object.fromEntries(Object.values(SOURCES).map((x) => [x.name, x.label])), genders: GENDERS })],
    ['GET', /^\/api\/listings$/, async (_m, _b, q) => listListings((q.get('status') ?? '').split(',').filter(Boolean), q.get('group'))],
    ['GET', /^\/api\/listings\/([^/]+)$/, async ([id]) => detail(id)],
    // La ficha completa al abrir el anuncio, y la IA lo vuelve a leer.
    ['POST', /^\/api\/listings\/([^/]+)\/full$/, async ([id]) => {
      const l = await db.get<StoredListing>('listings', id);
      if (!l) throw new HttpError(404, `no listing ${id}`);
      if (!l.detailRead) {
        const page = deps.fetchPage();
        if (!page) throw new HttpError(409, 'Reading the full listing needs the buscapiso extension');
        const why = await readFullListing(l, page, deps.fetchDirect ?? defaultFetchDirect);
        if (why) throw new HttpError(502, `Could not read the full listing (${why})`);
        await db.put('listings', l);
        const [d] = await rescore([l], await activeProfile(), { travel: await travel(), ai: await ai().catch(() => null),
          aiCache, now }, await discarded());
        await db.put('derived', d);
      }
      return detail(id);
    }],
    // El camino a cada destino, para dibujarlo; solo al abrir el anuncio.
    ['GET', /^\/api\/listings\/([^/]+)\/routes$/, async ([id]) => {
      const l = await db.get<StoredListing>('listings', id);
      if (!l) throw new HttpError(404, `no listing ${id}`);
      const p = await travel();
      const out: { name: string; route: Route | null }[] = [];
      for (const d of (await activeProfile()).destinations) {
        let route: Route | null = null;
        if (p?.route && l.lat !== null && l.lon !== null) {
          try { route = await p.route([l.lat, l.lon], d); } catch (e) { if (!(e instanceof TravelError)) throw e; }
        }
        out.push({ name: d.name, route });
      }
      return out;
    }],
    ['POST', /^\/api\/listings\/([^/]+)\/status$/, async ([id], b) => {
      if (!STATUSES.includes(b.status)) throw new HttpError(422, `invalid status ${b.status}`);
      if (!(await db.get('listings', id))) throw new HttpError(404, `no listing ${id}`);
      await db.update<UserState>('userState', id, (old) => {
        const u = old ?? { id, status: 'new', note: '', history: [] };
        if (b.note !== undefined && b.note !== null) u.note = b.note;
        u.status = b.status;
        u.history.push({ status: b.status, note: u.note, at: now().toISOString() });
        return u;
      });
      return detail(id);
    }],
    ['PUT', /^\/api\/listings\/([^/]+)\/note$/, async ([id], b) => {
      if (!(await db.get('listings', id))) throw new HttpError(404, `no listing ${id}`);
      await db.update<UserState>('userState', id, (old) =>
        ({ ...(old ?? { id, status: 'new', note: '', history: [] }), note: String(b.note ?? '') }));
      return detail(id);
    }],
    ['POST', /^\/api\/listings\/([^/]+)\/draft$/, async ([id]) => {
      const l = await db.get<StoredListing>('listings', id);
      if (!l) throw new HttpError(404, `no listing ${id}`);
      const p = (await ai(true))!;
      const c = (await contactCase(id))!;
      const { draftOne } = await import('../engine/ai/contact');
      try { return { text: await draftOne(p, c, await aboutMe(), await get('contact_template', '')) }; }
      catch (e) { throw aiFail(e); }
    }],
    // --- cola de contacto: buscapiso prepara los mensajes, la persona los envia.
    ['GET', /^\/api\/contact$/, async () => contactState()],
    ['PUT', /^\/api\/contact\/template$/, async (_m, b) => {
      const { MAX_TEMPLATE } = await import('../engine/ai/contact');
      await set('contact_template', String(b.template ?? '').slice(0, MAX_TEMPLATE));
      return contactState();
    }],
    ['PUT', /^\/api\/contact\/about$/, async (_m, b) => {
      const { MAX_ME } = await import('../engine/ai/contact');
      await set('contact_about', String(b.about ?? '').slice(0, MAX_ME));
      return contactState();
    }],
    ['POST', /^\/api\/contact\/add$/, async (_m, b) => {
      const q = await queue();
      for (const id of Array.isArray(b.ids) ? b.ids.map(String) : []) {
        if (!q.some((x) => x.id === id) && (await db.get('listings', id))) q.push({ id, text: '', source: '', sent_at: null });
      }
      await saveQueue(q);
      return contactState();
    }],
    ['PUT', /^\/api\/contact\/items\/([^/]+)$/, async ([id], b) => {
      await editItem(id, (x) => ({ ...x, text: String(b.text ?? ''), source: 'edited' }));
      return contactState();
    }],
    ['DELETE', /^\/api\/contact\/items\/([^/]+)$/, async ([id]) => {
      await saveQueue((await queue()).filter((x) => x.id !== id));
      return contactState();
    }],
    // Escribe los que estan sin texto (o los ids dados), con la IA o con la plantilla.
    ['POST', /^\/api\/contact\/write$/, async (_m, b) => {
      const { draftMany, fillTemplate } = await import('../engine/ai/contact');
      const q = await queue();
      const ids: string[] = Array.isArray(b.ids) ? b.ids.map(String) : [];
      const todo = q.filter((x) => !x.sent_at && (ids.length ? ids.includes(x.id) : !x.text.trim()));
      const cases = (await Promise.all(todo.map((x) => contactCase(x.id)))).filter((c): c is ContactCase => !!c);
      const template = await get('contact_template', '');
      let texts = new Map<string, string>();
      let error = '';
      let source: QueueItem['source'];
      if (b.mode === 'template') {
        if (!template.trim()) throw new HttpError(422, 'Write your template first');
        const lang: Lang = ['es', 'ca'].includes(b.lang) ? b.lang : 'en';
        texts = new Map(cases.map((c) => [c.id, fillTemplate(template, c, lang)]));
        source = 'template';
      } else {
        const p = (await ai(true))!;
        const r = await draftMany(p, cases, await aboutMe(), template, { sleep });
        texts = r.texts;
        const failed = r.stopped ?? r.failures.at(-1);
        if (failed && texts.size < cases.length) error = failed.message;
        source = 'ai';
      }
      await saveQueue((await queue()).map((x) => (texts.has(x.id) ? { ...x, text: texts.get(x.id)!, source } : x)));
      return { ...(await contactState()), written: texts.size, missing: cases.length - texts.size, error };
    }],
    // Para usar un chat sin API: el prompt con los que estan sin texto, numerados.
    ['POST', /^\/api\/contact\/prompt$/, async () => {
      const { chatPrompt } = await import('../engine/ai/contact');
      const q = (await queue()).filter((x) => !x.sent_at);
      const pending = q.some((x) => !x.text.trim()) ? q.filter((x) => !x.text.trim()) : q;
      const cases = (await Promise.all(pending.map((x) => contactCase(x.id)))).filter((c): c is ContactCase => !!c);
      if (!cases.length) throw new HttpError(422, 'There is nothing left to write');
      await set('contact_prompt_ids', cases.map((c) => c.id));
      return { prompt: chatPrompt(cases, await aboutMe(), await get('contact_template', '')), count: cases.length };
    }],
    ['POST', /^\/api\/contact\/paste$/, async (_m, b) => {
      const { readChatReply } = await import('../engine/ai/contact');
      const ids = await get<string[]>('contact_prompt_ids', []);
      if (!ids.length) throw new HttpError(422, 'Copy the prompt for a chat first');
      let reply: Map<string, string>;
      try { reply = readChatReply(String(b.text ?? '')); } catch (e) { throw new HttpError(422, (e as Error).message); }
      const texts = new Map<string, string>();
      ids.forEach((id, i) => { const t = reply.get(String(i + 1)); if (t) texts.set(id, t); });
      await saveQueue((await queue()).map((x) => (texts.has(x.id) && !x.sent_at ? { ...x, text: texts.get(x.id)!, source: 'chat' } : x)));
      return { ...(await contactState()), written: texts.size, missing: ids.length - texts.size, error: '' };
    }],
    // Enviado a mano: pasa a "contacted" si no iba mas adelante, y el mensaje queda en el historial.
    ['POST', /^\/api\/contact\/items\/([^/]+)\/sent$/, async ([id], b) => {
      const item = (await queue()).find((x) => x.id === id);
      if (!item) throw new HttpError(404, `${id} is not in the contact list`);
      if (typeof b.text === 'string' && b.text !== item.text) item.text = b.text;
      const u = await state(id);
      if (BEFORE_CONTACT.includes(u.status)) u.status = 'contacted';
      u.history.push({ status: u.status, note: u.note, at: now().toISOString(), message: item.text });
      await db.put('userState', u);
      await editItem(id, (x) => ({ ...x, text: item.text, sent_at: now().toISOString() }));
      return contactState();
    }],
    ['POST', /^\/api\/contact\/clear-sent$/, async () => {
      await saveQueue((await queue()).filter((x) => !x.sent_at));
      return contactState();
    }],
    ['GET', /^\/api\/portals\/health$/, async () => Object.entries(await get<HealthMap>('portal_health', {}))
      .map(([portal, h]) => ({ portal, label: SOURCES[portal]?.label ?? portal, ...h })).sort((a, b) => a.portal.localeCompare(b.portal))],
    ['GET', /^\/api\/profiles$/, async () => profileList()],
    ['GET', /^\/api\/profiles\/active$/, async () => activeProfile()],
    ['POST', /^\/api\/profiles\/suggest$/, async (_m, b) => {
      const p = (await ai(true))!;
      try { return await suggestProfile(p, String(b.text ?? '')); } catch (e) { throw aiFail(e); }
    }],
    ['GET', /^\/api\/profiles\/([^/]+)$/, async ([name]) => {
      const p = await db.get('profiles', name);
      if (!p) throw new HttpError(404, `no profile ${name}`);
      return parseProfile(p);
    }],
    ['PUT', /^\/api\/profiles\/([^/]+)$/, async ([name], b) => {
      if (b.name !== name) throw new HttpError(400, 'the profile name in the body must match the URL');
      const r = searchProfile.safeParse(b);
      if (!r.success) throw new HttpError(422, r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      if (!(await cityOf(r.data.city))) throw new HttpError(422, `city: ${r.data.city} is not set up; choose it in Settings → Search`);
      const first = (await db.count('profiles')) === 0;
      await db.put('profiles', r.data);
      if (first) await set('active_profile', name);
      return r.data;
    }],
    ['POST', /^\/api\/profiles\/([^/]+)\/activate$/, async ([name]) => {
      if (!(await db.get('profiles', name))) throw new HttpError(404, `no profile ${name}`);
      await set('active_profile', name);
      return profileList();
    }],
    ['DELETE', /^\/api\/profiles\/([^/]+)$/, async ([name]) => {
      if ((await activeProfile()).name === name) throw new HttpError(409, 'the active profile cannot be deleted');
      if (!(await db.get('profiles', name))) throw new HttpError(404, `no profile ${name}`);
      await db.delete('profiles', name);
      return undefined;
    }],
    ['POST', /^\/api\/searches$/, async (_m, b) => startSearch(b)],
    ['POST', /^\/api\/searches\/current\/stop$/, async () => {
      run.abort?.abort();
      await deps.onStop?.().catch(() => {});
      return { stopping: run.running };
    }],
    ['GET', /^\/api\/searches\/current$/, async () => ({ running: run.running, id: run.id, events: [...run.events], summary: run.summary })],
    // La bienvenida: solo para quien empieza (sin sitios, sin anuncios) y no la cerro.
    ['GET', /^\/api\/welcome$/, async () => ({
      show: !(await get('welcome_done', false)) && !(await activeProfile()).destinations.length && !(await db.count('listings')) })],
    ['PUT', /^\/api\/welcome$/, async () => { await set('welcome_done', true); return { show: false }; }],
    ['GET', /^\/api\/settings$/, async () => travelSettings()],
    ['PUT', /^\/api\/settings$/, async (_m, b) => {
      if (b.google_key !== undefined) await set('google_key', String(b.google_key).trim());
      const c = await travelConfig();
      const provider = b.travel_provider ?? c.provider;
      const url = String(b.motis_url ?? c.motisUrl).trim().replace(/\/+$/, '') || TRANSITOUS_URL;
      if (!http(url)) throw new HttpError(422, 'The server address must start with http:// or https://');
      if (provider === 'google' && !(await get('google_key', ''))) throw new HttpError(422, 'Google Routes needs an API key');
      if (!['transitous', 'google'].includes(provider)) throw new HttpError(422, `unknown travel provider ${provider}`);
      await set('travel_provider', provider);
      await set('motis_url', url);
      return travelSettings();
    }],
    ['POST', /^\/api\/settings\/test-route$/, async () => {
      const p = await activeProfile();
      const c = await activeCity();
      // De una zona de la ciudad a tu primer sitio, o al centro.
      const dest = p.destinations[0] ?? { name: c.name, lat: c.center[0], lon: c.center[1], mode: 'transit' as const,
        depart_at: '08:30', max_minutes: null, minute_weight: 1 };
      const from = c.areas.find((a) => Math.abs(a.lat - dest.lat) + Math.abs(a.lon - dest.lon) > 0.01) ?? c.areas[0];
      const origin: [number, number] = [from.lat, from.lon];
      const est = estimateTrip(origin[0], origin[1], dest);
      const out = { estimate: { minutes: est.minutes, detail: est.detail }, provider: null as null | object, error: null as string | null };
      const t = await travel(false);
      if (!t) out.error = 'Google Routes needs an API key in the settings';
      else {
        try {
          const [trip] = await t.trips([origin], dest);
          out.provider = trip ? { name: t.name, minutes: trip.minutes, detail: trip.detail } : null;
        } catch (e) { out.error = e instanceof TravelError ? e.message : String(e); }
      }
      return out;
    }],
    ['GET', /^\/api\/geocode$/, async (_m, _b, q) => {
      const text = q.get('q') ?? '';
      if (text.length < 2) throw new HttpError(422, 'Type at least two letters');
      const city = await activeCity();
      // Un sitio de otra ciudad (la sugerencia la nombra): se busca alli, sin la caja de esta.
      const other = (q.get('city') ?? '').trim();
      const elsewhere = other && !sameName(other, city.name);
      try { return await geocoder.search(elsewhere ? `${text}, ${other}, España` : text, elsewhere ? null : city.box); } catch (e) { throw new HttpError(502, `Address search is unavailable: ${(e as Error).message}`); }
    }],
    ['GET', /^\/api\/ai$/, async () => aiSettings()],
    ['PUT', /^\/api\/ai$/, async (_m, b) => {
      const provider = b.provider ?? (await aiConfig()).provider;
      if (b.key !== undefined && provider !== 'none') await set(`ai_key:${provider}`, String(b.key).trim());
      for (const [field, key] of [['provider', 'ai_provider'], ['model', 'ai_model'], ['base_url', 'ai_base_url']]) {
        if (b[field] !== undefined && b[field] !== null) await set(key, String(b[field]).trim());
      }
      return aiSettings();
    }],
    ['POST', /^\/api\/ai\/test$/, async () => {
      const p = (await ai(true))!;
      try { await p.text('Reply with the single word: ready', 'Are you there?', 2000); } catch (e) { throw aiFail(e); }
      return { ok: true, model: p.model, message: 'The AI answered.' };
    }],
    ['POST', /^\/api\/ai\/models$/, async (_m, b) => {
      const key = String(b.key ?? '').trim() || (await get('ai_key:openai_compat', ''));
      try { return { models: await listModels(String(b.base_url), key) }; } catch (e) { throw aiFail(e); }
    }],
    ['GET', /^\/api\/schedule$/, async () => schedule()],
    ['PUT', /^\/api\/schedule$/, async (_m, b) => {
      const hours = Number(b.hours ?? 0);
      if (hours && !(hours >= 2 && hours <= 24)) throw new HttpError(422, 'Search every 2 to 24 hours, or 0 to turn it off');
      await set('schedule_hours', hours);
      await set('schedule_from', b.from ?? '08:00');
      await set('schedule_to', b.to ?? '23:00');
      return schedule();
    }],
    ['GET', /^\/api\/notify$/, async () => notifySettings()],
    ['PUT', /^\/api\/notify$/, async (_m, b) => {
      if (b.enabled === true && !(await get('ntfy_topic', ''))) await set('ntfy_topic', randomTopic());
      if (b.enabled === false) await set('ntfy_topic', '');
      if (b.server !== undefined && b.server !== null) {
        const server = String(b.server).trim().replace(/\/+$/, '') || DEFAULT_SERVER;
        if (!http(server)) throw new HttpError(422, 'The ntfy server must start with http:// or https://');
        await set('ntfy_server', server);
      }
      if (b.min_score !== undefined && b.min_score !== null) await set('notify_min_score', Number(b.min_score));
      return notifySettings();
    }],
    ['POST', /^\/api\/notify\/test$/, async () => {
      const s = await notifySettings();
      if (!s.topic) throw new HttpError(422, 'Turn on phone notifications first');
      try {
        await ntfySend(s, 'buscapiso is connected', 'You will get a message like this when a good new room appears.');
      } catch (e) { throw new HttpError(502, `Could not reach ntfy: ${(e as Error).message}`); }
      return { ok: true };
    }],
    ['GET', /^\/api\/cities$/, async () => {
      const saved = [...Object.values(CITIES), ...(await db.all<City>('cities'))];
      const active = await activeCity();
      return { active: { ...citySummary(active), transit: await coverageOf(active) },
        saved: saved.map((c) => ({ city: c.city, name: c.name, province: c.province })) };
    }],
    ['GET', /^\/api\/cities\/search$/, async (_m, _b, q) => {
      const text = (q.get('q') ?? '').trim();
      if (text.length < 2) throw new HttpError(422, 'Type at least two letters');
      try { return await geocoder.cities(text); } catch (e) { throw new HttpError(502, `Place search is unavailable: ${(e as Error).message}`); }
    }],
    ['POST', /^\/api\/cities\/discover$/, async (_m, b) => startDiscovery(b as CityCandidate)],
    ['GET', /^\/api\/cities\/discover$/, async () => ({ running: discovery.running, log: [...discovery.log],
      result: discovery.result, error: discovery.error })],
    ['POST', /^\/api\/cities\/discover\/stop$/, async () => { discovery.abort?.abort(); return { stopping: discovery.running }; }],
    // La ciudad pasa al perfil activo; los anuncios de cada ciudad se guardan aparte.
    ['POST', /^\/api\/cities\/use$/, async (_m, b) => {
      const c = await cityOf(String(b.city ?? ''));
      if (!c) throw new HttpError(404, `no city ${b.city}`);
      const p = await activeProfile();
      await db.put('profiles', { ...p, city: c.city });
      return { ...citySummary(c), transit: await coverageOf(c) };
    }],
    ['GET', /^\/api\/neighbourhoods$/, async () => {
      const p = await activeProfile();
      const names = new Set(((await cityOf(p.city))?.areas ?? []).map((a) => a.name.split(',')[0].trim()));
      for (const l of await db.byCity<StoredListing>(p.city)) {
        for (const n of [l.neighbourhood, l.municipality]) if (n?.trim()) names.add(n.trim());
      }
      return { names: [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })) };
    }],
  ];

  // --- datos: exportar, importar, borrar -------------------------------------------
  const pending = new Map<string, ImportPreview>();
  routes.push(
    ['GET', /^\/api\/data\/export$/, async (_m, _b, q) => {
      const kind = q.get('kind') === 'backup' ? 'backup' : 'share';
      return (await import('./transfer')).exportData(db, kind, (await activeProfile()).city, now());
    }],
    ['POST', /^\/api\/data\/import\/preview$/, async (_m, body) => {
      const { previewImport, ImportError } = await import('./transfer');
      let p: ImportPreview;
      try { p = await previewImport(db, String(body.text ?? '')); } catch (e) {
        if (e instanceof ImportError) throw new HttpError(422, e.message);
        throw e;
      }
      const token = `${Date.now()}-${pending.size}`;
      pending.set(token, p);
      const { listings: _l, userState: _u, profiles: _p, settings: _s, ...summary } = p;
      return { token, ...summary, states: p.userState.length, profiles: p.profiles.length };
    }],
    ['POST', /^\/api\/data\/import\/apply$/, async (_m, body) => {
      const p = pending.get(String(body.token));
      if (!p) throw new HttpError(404, 'That import has expired; choose the file again');
      if (run.running) throw new HttpError(409, 'Wait for the search to finish before importing');
      pending.delete(String(body.token));
      const result = await (await import('./transfer')).applyImport(db, p);
      // Lo importado llega sin puntuar: este dispositivo puntua con su perfil.
      await rescoreAll(() => {});
      return result;
    }],
    ['GET', /^\/api\/data\/status$/, async () => {
      const est = await globalThis.navigator?.storage?.estimate?.().catch(() => undefined);
      const persisted = await globalThis.navigator?.storage?.persisted?.().catch(() => false);
      return { listings: await db.count('listings'), bytes: est?.usage ?? null, persisted: !!persisted };
    }],
    ['POST', /^\/api\/data\/clear$/, async () => {
      if (run.running) throw new HttpError(409, 'Wait for the search to finish');
      await db.clearAll();
      return { ok: true };
    }],
  );

  function aiFail(e: unknown): HttpError {
    if (e instanceof HttpError) return e;
    return new HttpError(502, e instanceof AIError ? e.message : String(e));
  }

  async function handle(method: string, url: string, body?: unknown): Promise<unknown> {
    const [path, query = ''] = url.split('?');
    for (const [m, re, fn] of routes) {
      if (m !== method) continue;
      const match = path.match(re);
      if (match) return fn(match.slice(1).map(decodeURIComponent), (body ?? {}) as B, new URLSearchParams(query));
    }
    throw new HttpError(404, `no route ${method} ${path}`);
  }

  return {
    handle,
    /** Eventos de la busqueda en curso, desde el primero (como el stream SSE
     * de antes); devuelve como dejar de escuchar. */
    subscribe(f: (e: SearchEvent) => void) {
      for (const e of [...run.events]) f(e);
      listeners.add(f);
      return () => { listeners.delete(f); };
    },
    activeProfile, rescoreAll, schedule, startSearch, isRunning: () => run.running,
  };
}

export type Backend = ReturnType<typeof createBackend>;
