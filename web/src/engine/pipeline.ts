// La busqueda de principio a fin: elegir zonas, rastrear los portales en
// paralelo, deduplicar, situar, leer fichas, guardar y puntuar.
//
// rescore() es la mitad que no rastrea: trayectos, IA, filtro y puntuacion.
// La usan tambien "Re-score now" y la importacion de un fichero.
import { applyFacts, describeFacts, extractMany, type AICache, type AIDerived } from './ai/extract';
import { AIError, estimateCost, type AIProvider } from './ai/providers';
import { CITIES, selectAreas, type City, type Trips } from './coverage';
import { dedupe } from './dedupe';
import type { PortalRun } from './health';
import type { Geocoder } from './geocode';
import { billsFromText, emptyDerived, listingId, withPriceChange, type Derived, type FetchPage, type RawListing, type StoredListing } from './model';
import { activeSources, DEFAULT_WEIGHTS, type Destination, type SearchProfile } from './profiles';
import { filter, score, type Scorable } from './ranking';
import { photoPlaces, priceContexts, scamSignals } from './signals';
import { makeNet, CAPTCHA_TIMEOUT_MS, type FetchDirect } from './net';
import { FATAL, mergeDetail, NetError, type SearchQuery, type Source } from './sources/base';
import { SOURCES } from './sources/index';
import { estimateTrip, haversineM, TravelError, type Origin, type Trip, type TravelProvider } from './travel';

export type EventKind = 'stage' | 'progress' | 'info' | 'warning' | 'captcha' | 'done' | 'error';
export interface SearchEvent { kind: EventKind; message: string; data: Record<string, unknown> }
export type Emit = (kind: EventKind, message: string, data?: Record<string, unknown>) => void;

export interface PipelineStore {
  discarded(profile?: string): Promise<Set<string>>;
  listings(city: string): Promise<StoredListing[]>;
  saveListings(ls: StoredListing[]): Promise<void>;
  saveDerived(ds: Derived[], profile?: string): Promise<void>;
  /** Que dio cada portal en esta busqueda (opcional: no todos los almacenes lo guardan). */
  recordHealth?(run: Record<string, PortalRun>, at: string): Promise<void>;
}

export interface Deps {
  /** La extension; null si no esta instalada. */
  fetchPage: FetchPage | null;
  /** Portales que admiten CORS: la web los pide sola. */
  fetchDirect: FetchDirect;
  store: PipelineStore;
  travel: TravelProvider | null;
  geocoder: Geocoder;
  ai: AIProvider | null;
  aiCache: AICache;
  notify?(items: { listing: StoredListing; derived: Derived }[], kind: 'room' | 'flat'): Promise<number>;
  now(): Date;
  sleep(ms: number): Promise<void>;
  random(): number;
  signal?: AbortSignal;
  /** La ciudad del perfil; sin ella, una de las hechas a mano. */
  city?: City;
}

export interface SearchOptions {
  pages?: number;
  skipDetails?: boolean;
  /** Otros perfiles de la misma ciudad y tipo a actualizar con un solo rastreo. */
  extraProfiles?: SearchProfile[];
}
export interface SearchSummary { accepted: number; possible: number; new: number; crawled: number }

/** Horario real para menos de esta parte de los anuncios (y al menos tantos
 * anuncios): la cobertura es irregular y se estima para todos. */
const PATCHY_SHARE = 0.8;
const PATCHY_MIN_LISTINGS = 10;
/** Cada cuanto se refresca la lista mientras se situan los anuncios. */
const LIVE_PREVIEW_MS = 5_000;
const localDate = (d: Date) => d.toLocaleDateString('sv-SE');
function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
const stage = (emit: Emit, step: number, message: string) => emit('stage', `${step}/5 ${message}`, { step, total: 5 });

class Cancelled extends Error {}

// --- la red de un portal ---------------------------------------------------
function netFor(src: Source, deps: Deps, emit: Emit) {
  return makeNet(src, { ...deps, onCaptcha: () => emit('captcha',
    `${src.name} wants you to confirm you're human: solve it in the tab that just opened.`,
    { portal: src.name, wait_seconds: CAPTCHA_TIMEOUT_MS / 1000 }) });
}

/** La ficha completa de un anuncio, al abrirlo: Idealista solo da 320
 * caracteres en el listado. Devuelve null si la leyo, o el motivo si no. */
export async function readFullListing(l: RawListing, fetchPage: FetchPage,
  fetchDirect: FetchDirect = async () => { throw new Error('not available here'); }): Promise<string | null> {
  const src = SOURCES[l.source];
  if (!src?.detail) return 'this portal has no separate full listing';
  const net = makeNet(src, { fetchPage, fetchDirect, sleep: async () => {}, random: () => 0 });
  try {
    mergeDetail(l, await src.detail(l, net));
    return null;
  } catch (e) {
    return e instanceof NetError ? e.reason : (e as Error).message;
  }
}

// --- un portal ------------------------------------------------------------
/** Unos pocos anuncios de cada pagina, para enseñarlos mientras se rastrea. */
function sampleOf(batch: RawListing[]) {
  return [...batch].sort((a, b) => Number(!!b.photo) - Number(!!a.photo)).slice(0, 3)
    .map((l) => ({ source: l.source, title: l.title, price: l.price, photo: l.photo, url: l.url,
      place: l.neighbourhood || l.municipality }));
}

/** Devuelve SIEMPRE lo recogido: un fallo a medias no invalida lo anterior. */
async function crawlSource(src: Source, q: SearchQuery, deps: Deps, emit: Emit): Promise<RawListing[]> {
  const out: RawListing[] = [];
  const seen = new Set<string>();
  try {
    for await (const { listings, label } of src.search(q, netFor(src, deps, emit))) {
      const batch = listings.filter((l) => !seen.has(l.sourceId));
      batch.forEach((l) => seen.add(l.sourceId));
      out.push(...batch);
      emit('info', `  ${src.name} ${label}: ${batch.length} listings`,
        { source: src.name, count: batch.length, page: true, found: out.length, sample: sampleOf(batch) });
    }
  } catch (e) {
    if (!(e instanceof NetError)) throw e;
    if (e.reason === 'cancelled') throw new Cancelled();
    if (e.reason === 'no-extension') {
      emit('warning', `  ${src.name} needs the buscapiso extension; skipping it`, { source: src.name });
    } else if (e.reason === 'not-allowed') {
      emit('warning', `  ${src.label} needs a newer buscapiso extension: update it to read this portal`, { source: src.name });
    } else if (e.reason === 'banned') {
      emit('warning', `  ${src.name} has blocked this connection for a while (it says it detected misuse). `
        + `It usually lifts within hours; the other portals go on. Keeping ${out.length} listings from it.`, { source: src.name, banned: true });
    } else if (FATAL.has(e.reason)) {
      emit('warning', `  ${src.name} is blocking us (${e.reason}); keeping ${out.length} listings from it`, { source: src.name });
    } else {
      emit('warning', `  ${src.name} failed (${e.reason.slice(0, 70)}); keeping ${out.length} listings from it`, { source: src.name });
    }
  }
  return out;
}

// --- puntuar ----------------------------------------------------------------
interface Working { stored: StoredListing; effective: Scorable; derived: Derived }

function tripsWithFallback(provider: TravelProvider | null, emit: Emit): Trips {
  let warned = false;
  return async (origins: Origin[], d: Destination) => {
    if (provider) {
      try {
        const real = await provider.trips(origins, d);
        return real.map((t, i) => t ?? estimateTrip(origins[i][0], origins[i][1], d));
      } catch (e) {
        if (!(e instanceof TravelError)) throw e;
        if (!warned) emit('warning', `    ${provider.name} did not answer (${e.message}); using estimated times`, { provider: provider.name });
        warned = true;
      }
    }
    return origins.map(([lat, lon]) => estimateTrip(lat, lon, d));
  };
}

function classify(ws: Working[], p: SearchProfile, discarded: Set<string>, today: string): void {
  const res = filter(ws.map((w) => w.effective), p, discarded);
  const byId = new Map(ws.map((w) => [w.stored.id, w]));
  for (const [l, why] of res.rejected) Object.assign(byId.get(l.id)!.derived, { group: 'rejected', rejectReason: why, score: 0, reasons: [] });
  for (const [group, list] of [['accepted', res.accepted], ['possible', res.possible]] as const) {
    for (const l of list) {
      const s = score(l, p, today);
      const w = byId.get(l.id)!;
      // Sin saber quien vive en el piso: a la lista con "Ask first", no aparte.
      const ask = group === 'possible' ? ['who lives there', ...s.ask] : s.ask;
      Object.assign(w.derived, { group, rejectReason: '', score: s.score, reasons: s.reasons, ask });
      // Los "posibles" solo se enseñan si puntuan bien.
      if (group === 'possible' && s.score < p.household.min_score_to_ask) {
        Object.assign(w.derived, { group: 'rejected', rejectReason: 'gender not confirmed and low score' });
      }
    }
  }
  // Lo que las busquedas dejaron de encontrar ya estara alquilado. Se cuenta
  // desde la busqueda mas reciente y no desde hoy: repuntuar tras un mes sin
  // buscar no debe vaciar la lista.
  const seen = (w: Working) => Date.parse(w.stored.lastSeen);
  // Por portal y tipo: un portal bloqueado dos semanas no deja sus anuncios como alquilados.
  const latestBy = new Map<string, number>();
  const groupOf = (w: Working) => `${w.stored.source}|${w.stored.type}`;
  for (const w of ws) {
    const t = seen(w);
    if (!Number.isNaN(t)) latestBy.set(groupOf(w), Math.max(latestBy.get(groupOf(w)) ?? -Infinity, t));
  }
  const maxDays = { ...DEFAULT_WEIGHTS, ...p.weights }.dias_sin_ver;
  for (const w of ws) {
    const days = Math.floor(((latestBy.get(groupOf(w)) ?? seen(w)) - seen(w)) / 86_400_000);
    if (w.derived.group !== 'rejected' && days >= maxDays) {
      Object.assign(w.derived, { group: 'rejected', rejectReason: `not found by your searches for ${days} days, probably let` });
    }
  }
}

const ranked = (ws: Working[]) => ws.filter((w) => w.derived.group !== 'rejected')
  .sort((a, b) => b.derived.score - a.derived.score);

function setTravel(w: Working, d: Destination, t: Trip) {
  w.effective.travel[d.name] = t.minutes;
  w.derived.travel[d.name] = t.minutes;
  w.derived.routes[d.name] = t.detail;
}

/** Margen del trayecto estimado al decidir si merece la pena preguntar a la IA. */
const ESTIMATE_SLACK_MIN = 15;

/** Falla incluso en el mejor caso: gastos no dichos a 0, genero no dicho como
 * el buscado, trayectos 15 min mas cortos. La IA no lo puede arreglar.
 * Devuelve el motivo, o null si aun puede valer. */
function hopeless(w: Working, p: SearchProfile, discarded: Set<string>): string | null {
  const e = w.effective;
  const best: Scorable = { ...e,
    expenses: e.expenses ?? 0,
    gender: e.gender === 'unknown' && p.household.gender !== 'any' ? p.household.gender : e.gender,
    travel: Object.fromEntries(Object.entries(e.travel).map(([k, v]) => [k, Math.max(0, v - ESTIMATE_SLACK_MIN)])) };
  return filter([best], p, discarded).rejected[0]?.[1] ?? null;
}

export interface RescoreOptions {
  /** Solo hechos ya guardados, sin llamar a la IA: para las vistas previas. */
  aiCacheOnly?: boolean;
  /** Uno por busqueda: si la IA se para, no se vuelve a llamar en esa busqueda. */
  breaker?: { stopped: AIError | null };
}

/** Trayectos, IA, filtro y puntuacion de los anuncios dados. No rastrea.
 * Lo barato primero: estimacion sin red, IA sobre lo que aun puede valer,
 * y horarios reales al final. */
/** Deseos de la IA que de verdad vienen de tu descripcion. Sin descripcion no
 * hay deseos; y precio, gastos o quien vive alli ya puntuan aparte, asi que
 * no cuentan dos veces aunque el modelo los ponga. */
const CHECKED_ELSEWHERE = /budget|price|€|euro|\bbills?\b|\b(?:wo)?men\b|female|male|girls?\b|boys?\b|gender/i;
export function ownWishes(wishes: string[], description: string): string[] {
  return description.trim() ? wishes.filter((x) => !CHECKED_ELSEWHERE.test(x)) : [];
}

export async function rescore(listings: StoredListing[], p: SearchProfile,
  deps: Pick<Deps, 'travel' | 'ai' | 'aiCache' | 'now'> & Partial<Pick<Deps, 'sleep' | 'signal'>>,
  discarded: Set<string>, emit: Emit = () => {}, opts: RescoreOptions = {}): Promise<Derived[]> {
  const today = localDate(deps.now());
  const ws: Working[] = listings.map((l) => {
    const bills = l.expenses === null ? billsFromText(`${l.title} ${l.description}`) : null;
    return { stored: l,
      effective: { ...l, travel: {}, aiTemporary: null, redFlags: [],
        ...(bills !== null ? { expenses: bills, billsFromText: true } : {}) },
      derived: { ...emptyDerived(l.id), alsoOn: [...(l.alsoOn ?? [])] } };
  });
  const placed = ws.filter((w) => w.stored.lat !== null && w.stored.lon !== null && w.stored.type === p.listing_type);
  const origins = (xs: Working[]): Origin[] => xs.map((w) => [w.stored.lat!, w.stored.lon!]);

  // 1. Estimacion para todos, sin red.
  for (const d of p.destinations) {
    for (const w of placed) setTravel(w, d, estimateTrip(w.stored.lat!, w.stored.lon!, d));
  }
  for (const w of placed) w.derived.travelSource = 'estimate';
  classify(ws, p, discarded, today);

  // 2. IA sobre todo lo que aun puede valer, en lotes. Un lote que falla se
  // salta; si fallan todos, aviso.
  if (deps.signal?.aborted) throw new Cancelled();
  if (deps.ai && p.crawl.ai_listings) {
    const ai = deps.ai;
    // Hidratar primero los hechos objetivos cacheados (0 llamadas): si otro perfil ya leyo un piso y sabemos su genero/gastos, hopeless() lo descarta sin gastar IA.
    const sameType = ws.filter((x) => x.stored.type === p.listing_type);
    const cachedObj = await extractMany(ai, sameType.map((w) => w.stored), deps.aiCache, { cacheOnly: true, seeker: p.description });
    const applyTo = (w: Working, facts: Parameters<typeof applyFacts>[1]) => {
      const { listing, ai: derived, filled } = applyFacts(w.effective, facts);
      derived.wishesMet = ownWishes(derived.wishesMet, p.description);
      derived.wishesMissed = ownWishes(derived.wishesMissed, p.description);
      w.effective = { ...listing, aiTemporary: derived.aiTemporary, redFlags: derived.redFlags,
        wishesMet: derived.wishesMet, wishesMissed: derived.wishesMissed,
        billsFromText: w.effective.billsFromText || filled.includes('expenses') };
      Object.assign(w.derived, derived satisfies AIDerived, { aiFacts: describeFacts(facts, filled) });
    };
    const objApplied = new Set<Working>();
    for (const w of sameType) {
      const f = cachedObj.facts.get(w.stored);
      if (f) { applyTo(w, f); objApplied.add(w); }
    }
    if (objApplied.size) classify(ws, p, discarded, today);

    const candidates: Working[] = [];
    for (const w of sameType) {
      const why = hopeless(w, p, discarded);
      if (why) w.derived.aiNote = `Not sent to the AI: ${why}`;
      else candidates.push(w);
    }
    // Los mejores primero: si la cuota se acaba a medias, se quedan sin IA los peores.
    candidates.sort((a, b) => b.derived.score - a.derived.score);
    const byListing = new Map(candidates.map((w) => [w.stored, w]));
    const before = { ...ai.usage };
    // Solo los n mejores van a la IA; los demas se quedan con lo que ya leyo, que no cuesta nada.
    const limit = p.crawl.ai_listings;
    const rest = await extractMany(ai, candidates.slice(limit).map((w) => w.stored), deps.aiCache,
      { cacheOnly: true, seeker: p.description });
    for (const w of candidates.slice(limit)) {
      if (!rest.facts.has(w.stored)) w.derived.aiNote = `Not sent to the AI: only the best ${limit} of each search are`;
    }
    const r = await extractMany(ai, candidates.slice(0, limit).map((w) => w.stored), deps.aiCache, { sleep: deps.sleep,
      cacheOnly: opts.aiCacheOnly, breaker: opts.breaker, seeker: p.description, signal: deps.signal,
      onProgress: (done, total) => emit('progress', `    AI ${done}/${total}`, { done, total }) });
    for (const [l, f] of rest.facts) r.facts.set(l, f);
    for (const [l, facts] of r.facts) {
      const w = byListing.get(l)!;
      if (objApplied.has(w)) {
        // Reaplicar sobre el anuncio base para no acumular hechos duplicados.
        const bills = w.stored.expenses === null ? billsFromText(`${w.stored.title} ${w.stored.description}`) : null;
        w.effective = { ...w.stored, travel: { ...w.effective.travel }, aiTemporary: null, redFlags: [],
          ...(bills !== null ? { expenses: bills, billsFromText: true } : {}) };
      }
      applyTo(w, facts);
    }
    const failed = r.stopped ?? r.failures.at(-1);
    if (failed && !opts.aiCacheOnly) {
      for (const w of candidates.slice(0, limit)) if (!r.facts.has(w.stored)) w.derived.aiNote = `The AI could not read it: ${failed.message}`;
    }
    if (r.stopped && r.calls) {
      emit('warning', `    AI stopped for this search: ${r.stopped.message}. The other listings keep their score without it.`,
        { ai: 'stopped' });
    } else if (r.calls && !r.facts.size && r.failures.length) {
      emit('warning', `    The AI did not answer (${r.failures.at(-1)!.message}); going on without it`);
    }
    // Lotes sueltos que fallaron sin parar la IA: que se vea por que.
    const others = r.failures.filter((e) => e !== r.stopped);
    if (others.length && r.facts.size) {
      const why = [...new Set(others.map((e) => e.message))].slice(0, 2).join('; ');
      emit('warning', `    AI: ${others.length} call${others.length === 1 ? '' : 's'} failed (${why})`);
    }
    if (r.calls || r.facts.size) {
      // Lo gastado en esta busqueda, no desde que se abrio la pagina.
      const spent = { calls: ai.usage.calls - before.calls, inputTokens: ai.usage.inputTokens - before.inputTokens,
        outputTokens: ai.usage.outputTokens - before.outputTokens };
      const tokens = spent.inputTokens + spent.outputTokens;
      const cost = estimateCost(ai.model, spent);
      emit('info', `    AI: ${r.facts.size} of ${candidates.length} listings described, ${r.calls} calls, ${tokens} tokens`
        + (cost === null ? '' : `, about $${cost.toFixed(3)}`),
        { calls: ai.usage.calls, aiRead: r.facts.size, aiCandidates: candidates.length, aiCalls: r.calls, aiTokens: tokens,
          aiCost: cost });
    }
    classify(ws, p, discarded, today);
  }

  // 3. Horarios reales: transporte publico con Transitous es una peticion por
  // destino, asi que va para todos; lo demas, para los mejores.
  if (deps.signal?.aborted) throw new Cancelled();
  if (deps.travel && p.destinations.length) {
    const top = ranked(ws).filter((w) => placed.includes(w)).slice(0, p.crawl.real_travel_times);
    const complete = new Map<Working, boolean>();
    // Por sitio: un sitio mal situado (en otra ciudad) no debe esconder que
    // los demas si tienen horario real.
    const perPlace: string[] = [];
    try {
      for (const d of p.destinations) {
        if (deps.signal?.aborted) throw new Cancelled();
        const cheap = deps.travel.name === 'transitous' && d.mode === 'transit';
        const who = cheap ? placed : top;
        if (!who.length) continue;
        const trips = await deps.travel.trips(origins(who), d);
        const got = trips.filter(Boolean).length;
        // Con horario real solo para una parte (a Transitous le faltan los
        // autobuses de una ciudad), los de cerca del tranvia saldrian ganando:
        // mejor estimar para todos y decirlo.
        const patchy = got > 0 && who.length >= PATCHY_MIN_LISTINGS && got / who.length < PATCHY_SHARE;
        who.forEach((w, i) => {
          const t = patchy ? null : trips[i];
          if (t) setTravel(w, d, t);
          complete.set(w, (complete.get(w) ?? true) && !!t);
        });
        perPlace.push(`${d.name}: ${got} of ${who.length}${patchy ? ', estimated' : ''}`);
        if (patchy) {
          emit('warning', `    ${deps.travel.name} only has timetables near ${got} of ${who.length} listings for ${d.name}: `
            + `it probably lacks some of this city's buses or trains. So that listings near the lines it has don't come `
            + `out ahead, all times to ${d.name} are estimates.`, { place: d.name, patchy: true });
        }
        if (!got && who.length >= 3) {
          // O el sitio esta mal puesto, o el proveedor no tiene calles ahi
          // (Transitous tiene huecos: el este del Retiro, en 2026-10).
          emit('warning', `    ${deps.travel.name} found no way to ${d.name} from any of these listings, so its times are `
            + `estimates. Either ${d.name} is in the wrong spot (check Settings → Places & travel), or ${deps.travel.name} `
            + `has no map data around it.`, { place: d.name });
        }
      }
      for (const [w, ok] of complete) if (ok) w.derived.travelSource = deps.travel.name;
      emit('info', `    Real timetables (${deps.travel.name}): ${perPlace.join(', ')}`);
    } catch (e) {
      if (!(e instanceof TravelError)) throw e;
      emit('warning', `    ${deps.travel.name} did not answer (${e.message}); using estimated times`, { provider: deps.travel.name });
    }
    classify(ws, p, discarded, today);
  }
  // 4. Precio frente a la zona y señales de estafa: reglas, sin red ni IA.
  const mine = ws.map((w) => w.stored).filter((l) => l.type === p.listing_type);
  const prices = priceContexts(mine, p.listing_type, p.listing_type === 'flat' ? p.flat.max_rent : p.budget.max_total);
  const photos = photoPlaces(mine);
  for (const w of ws) {
    const ctx = prices.get(w.stored.id) ?? null;
    w.derived.priceContext = ctx;
    w.derived.scamSignals = scamSignals(w.stored, ctx ?? undefined, photos);
    for (const s of w.derived.scamSignals) w.derived.reasons.push(`Check before paying: ${s}`);
  }
  return ws.map((w) => w.derived);
}

/** Combina varios perfiles de la misma ciudad y tipo en un perfil de rastreo amplio
 * para leer cada portal una sola vez (union de zonas, presupuesto mas alto, sin filtro de genero si difieren). */
export function combinedCrawlProfile(primary: SearchProfile, extras: SearchProfile[]): SearchProfile {
  const all = [primary, ...extras];
  const dests: Destination[] = [];
  const seenDest = new Set<string>();
  for (const x of all) {
    for (const d of x.destinations) {
      const k = `${d.lat.toFixed(4)}|${d.lon.toFixed(4)}|${d.mode}|${d.max_minutes ?? ''}`;
      if (seenDest.has(k)) continue;
      seenDest.add(k);
      dests.push({ ...d, name: `${x.name}:${d.name}` });
    }
  }
  const sameGender = all.every((x) => x.household.gender === primary.household.gender);
  const sources = [...new Set(all.flatMap((x) => x.sources))];
  const flat_sources = [...new Set(all.flatMap((x) => x.flat_sources))];
  return {
    ...primary,
    destinations: dests,
    sources,
    flat_sources,
    budget: { ...primary.budget, max_total: Math.max(...all.map((x) => x.budget.max_total)) },
    flat: { ...primary.flat, max_rent: Math.max(...all.map((x) => x.flat.max_rent)) },
    household: { ...primary.household, gender: sameGender ? primary.household.gender : 'any' },
    idealista: {
      max_price: null,
      no_live_in_owner: all.every((x) => x.idealista.no_live_in_owner),
      with_students: all.every((x) => x.idealista.with_students),
      with_workers: all.every((x) => x.idealista.with_workers),
      exterior: all.every((x) => x.idealista.exterior),
      non_smokers: all.every((x) => x.idealista.non_smokers),
      last_48h: all.every((x) => x.idealista.last_48h),
    },
  };
}

// --- la busqueda ----------------------------------------------------------
export async function runSearch(p: SearchProfile, deps: Deps, rawEmit: Emit, opts: SearchOptions = {}): Promise<SearchSummary> {
  const city = deps.city ?? CITIES[p.city];
  if (!city) throw new Error(`unknown city ${p.city}: choose it again in Settings`);
  deps.geocoder.useCity(city);
  const extras = (opts.extraProfiles ?? []).filter((x) => x.name !== p.name && x.city === p.city && x.listing_type === p.listing_type);
  const crawlP = extras.length ? combinedCrawlProfile(p, extras) : p;
  const pages = opts.pages ?? p.crawl.max_pages;
  // Cada evento lleva los segundos desde el inicio, y cada etapa dice cuanto
  // tardo: si una busqueda es lenta, el registro dice donde.
  const clock = () => deps.now().getTime();
  const start = clock();
  let lap = start;
  // Lo que dio cada portal, para el panel de salud: el ultimo aviso y cuantos anuncios al terminar.
  const health: Record<string, PortalRun> = {};
  const emit: Emit = (kind, message, data = {}) => {
    const n = typeof data.source === 'string' ? data.source : '';
    if (n && kind === 'warning') (health[n] ??= { found: 0, error: null }).error = message.trim().slice(0, 160);
    if (n && data.finished) (health[n] ??= { found: 0, error: null }).found = Number(data.found) || 0;
    rawEmit(kind, message, { ...data, elapsed: Math.round((clock() - start) / 1000) });
  };
  const took = () => {
    const t = clock();
    emit('info', `    took ${duration(t - lap)}`);
    lap = t;
  };
  const next = (step: number, message: string) => { took(); stage(emit, step, message); };
  // Si la IA se para (cuota agotada), no se la vuelve a llamar en esta busqueda.
  const breaker = { stopped: null as AIError | null };
  // Resultados a medias en la lista mientras sigue: no se espera al final.
  const preview = async (ds: Derived[], message: string) => {
    await deps.store.saveDerived(ds);
    emit('info', `    ${message}`, { results: true });
  };
  // Un sitio a cientos de km (situado en otra ciudad) estropea los trayectos y la eleccion de zonas.
  for (const d of p.destinations) {
    const km = haversineM(city.center[0], city.center[1], d.lat, d.lon) / 1000;
    if (km > 60) emit('warning', `${d.name} is ${Math.round(km)} km from ${city.name}. If that's wrong, move it in Settings → Places & travel.`,
      { place: d.name });
  }
  try {
    stage(emit, 1, extras.length ? `Choosing areas and reading the portals for ${extras.length + 1} profiles...` : 'Choosing areas and reading the portals...');
    const areas = await selectAreas(city.areas, crawlP.destinations, tripsWithFallback(deps.travel, emit));
    emit('info', `Areas to search: ${areas.length}`, { zones: areas.map((a) => a.name) });
    const names = activeSources(crawlP).filter((n) => SOURCES[n]?.types.includes(crawlP.listing_type));
    const queryFor = (n: string): SearchQuery => ({ profile: crawlP, type: crawlP.listing_type, city, areas, pages,
      emit: (kind, message, data = {}) => emit(kind, message, { ...data, source: n }) });
    // Paginas como mucho por portal: la barra de progreso del rastreo.
    emit('info', `Reading ${names.join(', ')}...`,
      { plan: Object.fromEntries(names.map((n) => [n, SOURCES[n].planned?.(queryFor(n)) ?? pages])) });
    const results = await Promise.all(names.map((n) => crawlSource(SOURCES[n], queryFor(n), deps, emit)
      .catch((e) => {
        if (e instanceof Cancelled) throw e;
        // Que un portal falle no debe tumbar la busqueda entera.
        emit('warning', `  ${n} failed (${String((e as Error).message).slice(0, 70)}); going on with the rest`, { source: n });
        return [] as RawListing[];
      })
      .then((ls) => {
        emit('info', `  ${n} finished: ${ls.length} listings`, { source: n, finished: true, found: ls.length });
        return ls;
      })));
    const raw = results.flat();
    await deps.store.recordHealth?.(Object.fromEntries(names.map((n) => [n, health[n] ?? { found: 0, error: null }])),
      deps.now().toISOString()).catch(() => {});
    if (!raw.length) {
      emit('warning', 'Nothing could be read from the portals. Try again in a few minutes: they block for a while after many requests in a row.');
      emit('done', 'Done', { new: 0, accepted: 0, possible: 0, crawled: 0 });
      return { accepted: 0, possible: 0, new: 0, crawled: 0 };
    }
    const { unique, alsoOn, merged } = dedupe(raw);
    emit('info', merged ? `    ${raw.length} listings, ${merged} were on two portals -> ${unique.length}` : `    ${unique.length} listings found`);

    next(2, 'Placing them on the map by neighbourhood...');
    const before = await deps.store.listings(p.city);
    const known = new Map(before.map((l) => [l.id, l]));
    const now = deps.now().toISOString();
    const stored: StoredListing[] = unique.map((l) => {
      const id = listingId(l.source, l.sourceId);
      const old = known.get(id);
      // Lo que ya leimos de la ficha no se pierde al volver a ver el listado,
      // ni una posicion ya conocida.
      const detail = old?.detailRead && !l.detailRead ? pickDetail(old) : {};
      const where = l.lat === null && old?.lat != null
        ? { lat: old.lat, lon: old.lon, approximateLocation: old.approximateLocation } : {};
      const priceHistory = withPriceChange(old, l.price, now);
      return { ...l, ...detail, ...where, id, city: p.city, firstSeen: old?.firstSeen ?? now, lastSeen: now,
        alsoOn: alsoOn.get(l) ?? old?.alsoOn ?? [], ...(priceHistory ? { priceHistory } : {}) };
    });
    // Guardado antes de situarlos: parar aqui no pierde lo rastreado.
    await deps.store.saveListings(stored);
    const discarded = await deps.store.discarded();
    // Vista previa sin red: estimaciones y solo la IA ya guardada. Los que
    // tienen posicion aparecen en la lista y el mapa mientras se situan los demas.
    const quick = async () => rescore(await deps.store.listings(p.city), p, { ...deps, travel: null }, discarded,
      () => {}, { aiCacheOnly: true });
    await preview(await quick(), 'Listings with a position are in the list; placing the rest...');
    // Solo se geocodifica lo que el portal no situa; una posicion difuminada
    // a proposito por el portal se respeta.
    const noCoords = new Set(stored.filter((_, k) => unique[k].lat === null).map((l) => l.id));
    const unplaced = stored.filter((l) => l.lat === null);
    let i = 0;
    let shown = clock();
    let pending: StoredListing[] = [];
    // Los del mismo barrio comparten sitio: se pregunta una vez por barrio (a
    // 1,1 s cada pregunta nueva) y el resto copia la respuesta.
    const groups = new Map<string, StoredListing[]>();
    for (const l of unplaced) {
      const k = `${l.neighbourhood}|${l.municipality}`;
      groups.set(k, [...(groups.get(k) ?? []), l]);
    }
    const leader = new Map<string, StoredListing>();
    for (const l of [...groups.values()].flat()) {
      if (deps.signal?.aborted) throw new Cancelled();
      const k = `${l.neighbourhood}|${l.municipality}`;
      const first = leader.get(k);
      if (!first) { leader.set(k, l); await deps.geocoder.placeRoughly(l); }
      else if (first.lat !== null) { [l.lat, l.lon, l.approximateLocation] = [first.lat, first.lon, true]; }
      pending.push(l);
      if (++i % 25 === 0) emit('progress', `    ${i}/${unplaced.length}`, { done: i, total: unplaced.length });
      if (clock() - shown >= LIVE_PREVIEW_MS) {
        await deps.store.saveListings(pending);
        pending = [];
        await preview(await quick(), `${i} of ${unplaced.length} placed`);
        shown = clock();
      }
    }
    if (pending.length) await deps.store.saveListings(pending);

    next(3, 'Calculating travel times and scores...');
    let all = await deps.store.listings(p.city);
    // La calle exacta solo para los mejores. Para elegirlos basta la
    // estimacion sobre el barrio, sin red.
    const guess = await quick();
    await preview(guess, 'Everything is placed, with estimated times; refining them...');
    const byId = new Map(all.map((l) => [l.id, l]));
    const best = guess.filter((d) => d.group !== 'rejected').sort((a, b) => b.score - a.score)
      .slice(0, p.crawl.real_travel_times).map((d) => byId.get(d.id)!);
    const vague = best.filter((l) => noCoords.has(l.id) && l.approximateLocation && l.address);
    let pinned = 0;
    for (const l of vague) {
      if (deps.signal?.aborted) throw new Cancelled();
      if (await deps.geocoder.pinpoint(l)) pinned++;
    }
    if (vague.length) emit('info', `    Exact address found for ${pinned} of ${vague.length} of the best`);
    if (pinned) {
      await deps.store.saveListings(vague);
      all = await deps.store.listings(p.city);
    }
    let derived = await rescore(all, p, deps, discarded, emit, { breaker });
    await preview(derived, 'Results updated with travel times');

    // 4. Fichas de los mejores, en los portales cuyo listado se queda corto
    // (Idealista: dueño, visitas, parejas).
    const top = new Map(derived.filter((d) => d.group === 'accepted').map((d) => [d.id, d]));
    const fresh = new Map((await deps.store.listings(p.city)).map((l) => [l.id, l]));
    const toRead = [...top.values()].sort((a, b) => b.score - a.score)
      .map((d) => fresh.get(d.id))
      .filter((l): l is StoredListing => !!l && SOURCES[l.source]?.details === 'best' && !l.detailRead)
      .slice(0, p.crawl.details_to_read);
    if (toRead.length && !opts.skipDetails && deps.fetchPage) {
      next(4, `Reading the ${toRead.length} best full listings (guests, owner)...`);
      let read = 0;
      const nets = new Map<string, ReturnType<typeof netFor>>();
      for (const l of toRead) {
        const src = SOURCES[l.source];
        if (!nets.has(src.name)) nets.set(src.name, netFor(src, deps, emit));
        try {
          mergeDetail(l, await src.detail!(l, nets.get(src.name)!));
          read++;
        } catch (e) {
          if (!(e instanceof NetError)) throw e;
          if (e.reason === 'cancelled') throw new Cancelled();
          if (FATAL.has(e.reason)) { emit('warning', '  blocked while reading full listings; keeping what we have'); break; }
        }
      }
      await deps.store.saveListings(toRead);
      derived = await rescore(await deps.store.listings(p.city), p, deps, discarded, emit, { breaker });
      emit('info', `    ${read} full listings read`);
    } else next(4, 'Full listings skipped');

    next(5, 'Saving...');
    await deps.store.saveDerived(derived, p.name);
    if (extras.length) {
      const latestAll = await deps.store.listings(p.city);
      for (const other of extras) {
        if (deps.signal?.aborted) throw new Cancelled();
        emit('info', `  Scoring for ${other.name}...`);
        const otherDiscarded = await deps.store.discarded(other.name);
        const otherDerived = await rescore(latestAll, other, deps, otherDiscarded, emit, { breaker });
        await deps.store.saveDerived(otherDerived, other.name);
      }
    }
    const newIds = new Set(stored.filter((l) => !known.has(l.id)).map((l) => l.id));
    const accepted = derived.filter((d) => d.group === 'accepted');
    const possible = derived.filter((d) => d.group === 'possible');
    const summary = { accepted: accepted.length, possible: possible.length,
      new: [...accepted, ...possible].filter((d) => newIds.has(d.id)).length, crawled: unique.length };
    if (deps.notify) {
      const byId = new Map(stored.map((l) => [l.id, l]));
      await deps.notify(accepted.filter((d) => newIds.has(d.id)).map((d) => ({ listing: byId.get(d.id)!, derived: d })), p.listing_type)
        .catch(() => 0);
    }
    took();
    emit('info', `    ${summary.accepted} fit all your criteria, ${summary.possible} to ask about`);
    emit('done', 'Done', { ...summary });
    return summary;
  } catch (e) {
    if (e instanceof Cancelled) {
      emit('error', 'Search stopped', { cancelled: true });
      return { accepted: 0, possible: 0, new: 0, crawled: 0 };
    }
    emit('error', `The search failed: ${(e as Error).message}`);
    throw e;
  }
}

const DETAIL_FIELDS: (keyof RawListing)[] = ['ownerLivesIn', 'visitsAllowed', 'couplesAllowed', 'smokingAllowed',
  'roommateAges', 'roommateOccupation', 'atmosphere', 'exterior', 'minStayMonths', 'availableFrom', 'description',
  'detailRead', 'gender', 'genderConfirmed'];
function pickDetail(l: StoredListing): Partial<RawListing> {
  return Object.fromEntries(DETAIL_FIELDS.map((k) => [k, l[k]]));
}
