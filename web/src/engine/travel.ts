// Tiempos de trayecto desde el navegador. Transitous (MOTIS) por defecto, sin
// clave; Google Routes con la clave de cada persona; o un MOTIS propio. Si el
// proveedor no responde, una estimacion en linea recta, marcada como tal.
import type { Destination } from './profiles';

export interface Trip { minutes: number; detail: string; source: string }
export type Origin = [number, number];

export class TravelError extends Error {}

export interface Http {
  getJson(url: string): Promise<unknown>;
  postJson(url: string, headers: Record<string, string>, body: unknown): Promise<unknown>;
}

export const browserHttp: Http = {
  async getJson(url) {
    const r = await fetch(url);
    if (!r.ok) throw new TravelError(`HTTP ${r.status}`);
    return r.json();
  },
  async postJson(url, headers, body) {
    const r = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    if (!r.ok) throw new TravelError(`HTTP ${r.status}`);
    return r.json();
  },
};

/** Un tramo del camino, para dibujarlo: andar, bici o una linea concreta. */
export interface Leg {
  mode: 'walk' | 'bike' | 'transit';
  line: string;
  color: string | null;
  from: string;
  to: string;
  minutes: number;
  points: Origin[];
}
export interface Route { minutes: number; legs: Leg[] }

export interface TravelProvider {
  name: string;
  trips(origins: Origin[], dest: Destination): Promise<(Trip | null)[]>;
  /** El camino entero, tramo a tramo; solo los proveedores que lo saben dar. */
  route?(from: Origin, dest: Destination): Promise<Route | null>;
}

/** Polilinea codificada (algoritmo de Google) con la precision que diga el servidor. */
export function decodePolyline(s: string, precision = 5): Origin[] {
  const f = 10 ** precision;
  const out: Origin[] = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let shift = 0, result = 0, b: number;
    do {
      b = s.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lat / f, lon / f]);
  }
  return out;
}

const WALK_M_MIN = 75;        // 4,5 km/h
const DETOUR = 1.3;           // la calle no va en linea recta
const BIKE_M_MIN = 250;       // 15 km/h
const BIKE_EXTRA_MIN = 2;     // coger y dejar la bici
const TRANSIT_M_MIN = 330;    // ~20 km/h de media puerta a puerta
const TRANSIT_EXTRA_MIN = 8;  // andar a la parada y esperar
const STOP_RADIUS_M = 1200;

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000, rad = Math.PI / 180;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const walkMinutes = (m: number) => (m * DETOUR) / WALK_M_MIN;

/** Respaldo sin red: linea recta corregida por el rodeo de las calles. */
export function estimateTrip(lat: number, lon: number, d: Destination): Trip {
  const m = haversineM(lat, lon, d.lat, d.lon);
  if (d.mode === 'walk') return { minutes: walkMinutes(m), detail: 'walk', source: 'estimate' };
  if (d.mode === 'bike') return { minutes: (m * DETOUR) / BIKE_M_MIN + BIKE_EXTRA_MIN, detail: 'bike', source: 'estimate' };
  const transit = TRANSIT_EXTRA_MIN + (m * DETOUR) / TRANSIT_M_MIN;
  return { minutes: Math.min(walkMinutes(m), transit), detail: 'estimate', source: 'estimate' };
}

/** Desfase de Madrid respecto a UTC en ese instante, en minutos. */
function madridOffset(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** Proximo dia laborable, a partir de mañana, a esa hora de Madrid. Los
 * horarios reales cambian con el dia: un martes a las 8:30 no es un domingo. */
export function nextDeparture(hhmm: string, now: Date): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const local = new Date(now.getTime() + madridOffset(now) * 60000);
  const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1));
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() + 1);
  const guess = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m);
  return new Date(guess - madridOffset(new Date(guess)) * 60000);
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

const pathM = (p: Origin[]) => p.slice(1).reduce((m, [lat, lon], i) => m + haversineM(p[i][0], p[i][1], lat, lon), 0);

/** El trazo de un tramo. Algunas redes (Cercanias de Renfe) llegan con
 * formas que MOTIS corta mal: Nuevos Ministerios -> Sol bajando hasta Getafe.
 * Si el trazo es mucho mas largo que ir de parada en parada, se unen las paradas. */
function legPoints(l: Json): Origin[] {
  const shape = l.legGeometry?.points ? decodePolyline(l.legGeometry.points, l.legGeometry.precision ?? 7) : [];
  const stops = [l.from, ...(l.intermediateStops ?? []), l.to]
    .filter((s: Json | undefined) => Number.isFinite(s?.lat) && Number.isFinite(s?.lon))
    .map((s: Json): Origin => [s.lat, s.lon]);
  if (l.mode === 'WALK' || l.mode === 'BIKE' || stops.length < 2) return shape;
  const direct = pathM(stops);
  return shape.length < 2 || pathM(shape) > 2 * direct + 1000 ? stops : shape;
}

export const TRANSITOUS_URL = 'https://api.transitous.org';

type Json = Record<string, any>;  // eslint-disable-line @typescript-eslint/no-explicit-any

/** Que parte de la ciudad tiene una parada a mano (a STOP_RADIUS_M) desde la
 * que se llega: puntos cada 500 m dentro de la caja y a menos de `radiusKm`
 * del centro. Parques, rio o mar cuentan como no cubiertos: por encima de
 * 0,8, la cobertura es practicamente completa. */
export function stopCoverage(stops: Stop[], center: [number, number], box: [number, number, number, number],
  radiusKm = 5): number {
  const [w, n, e, s] = box;
  const dLat = 0.0045, dLon = 0.0045 / Math.cos((center[0] * Math.PI) / 180);
  const cells = new Map<string, Stop[]>();
  const cell = (lat: number, lon: number) => `${Math.trunc(lat * 50)},${Math.trunc(lon * 50)}`;
  for (const st of stops) {
    const k = cell(st[0], st[1]);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k)!.push(st);
  }
  let points = 0, covered = 0;
  for (let lat = s; lat <= n; lat += dLat) {
    for (let lon = w; lon <= e; lon += dLon) {
      if (haversineM(center[0], center[1], lat, lon) > radiusKm * 1000) continue;
      points++;
      const ci = Math.trunc(lat * 50), cj = Math.trunc(lon * 50);
      let near = false;
      for (let di = -1; di <= 1 && !near; di++) for (let dj = -1; dj <= 1 && !near; dj++) {
        near = (cells.get(`${ci + di},${cj + dj}`) ?? []).some((st) => haversineM(lat, lon, st[0], st[1]) <= STOP_RADIUS_M);
      }
      if (near) covered++;
    }
  }
  return points ? covered / points : 0;
}

/** Transitous o cualquier MOTIS. Desde el navegador no se puede fijar el
 * User-Agent: Transitous acepta el Referer y el contacto en la web. */
export class TransitousProvider implements TravelProvider {
  name = 'transitous';
  /** `stops`: donde guardar, por sitio y hora, las paradas desde las que se
   * llega (unos dias): con ellas, un anuncio nuevo no necesita otra pregunta. */
  constructor(private base = TRANSITOUS_URL, private http: Http = browserHttp,
    private now: () => Date = () => new Date(), private stops: TravelCache | null = null, private stopsDays = 3) {
    this.base = base.replace(/\/+$/, '');
  }

  async trips(origins: Origin[], d: Destination): Promise<(Trip | null)[]> {
    return d.mode === 'transit' ? this.allToOne(origins, d) : this.direct(origins, d);
  }

  /** Las paradas desde las que se llega a `d` a su hora: [lat, lon, minutos, nombre]. */
  async reachingStops(d: Destination): Promise<Stop[]> {
    const key = ['stops', this.base, d.depart_at, roundCell(d.lat), roundCell(d.lon)].join('|');
    const limit = this.now().getTime() - this.stopsDays * 86_400_000;
    const hit = (await this.stops?.get(key)) as CachedStops | undefined;
    if (hit?.stops && Date.parse(hit.at) >= limit) return hit.stops;
    const q = new URLSearchParams({ one: `${d.lat},${d.lon}`, time: iso(nextDeparture(d.depart_at, this.now())),
      arriveBy: 'true', maxTravelTime: '90' });
    let all: Json[];
    try {
      all = ((await this.http.getJson(`${this.base}/api/v1/one-to-all?${q}`)) as Json).all;
      if (!Array.isArray(all)) throw new Error('no "all" in the answer');
    } catch (e) {
      throw new TravelError(`Transitous did not answer: ${(e as Error).message}`);
    }
    const stops: Stop[] = all.map((x) => [x.place.lat, x.place.lon, Number(x.duration), x.place.name ?? '']);
    await this.stops?.put(key, { stops, at: this.now().toISOString() });
    return stops;
  }

  /** Una sola consulta para todos los origenes: desde cada parada, cuanto
   * antes hay que salir para llegar al destino a la hora fijada. */
  private async allToOne(origins: Origin[], d: Destination) {
    const cells = new Map<string, Stop[]>();
    const cell = (lat: number, lon: number) => `${Math.trunc(lat * 50)},${Math.trunc(lon * 50)}`;
    for (const s of await this.reachingStops(d)) {
      const k = cell(s[0], s[1]);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k)!.push(s);
    }
    return origins.map(([lat, lon]) => {
      let best: [number, string] | null = null;
      const ci = Math.trunc(lat * 50), cj = Math.trunc(lon * 50);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        for (const [plat, plon, mins, name] of cells.get(`${ci + di},${cj + dj}`) ?? []) {
          const m = haversineM(lat, lon, plat, plon);
          if (m <= STOP_RADIUS_M) {
            const total = mins + walkMinutes(m);
            if (!best || total < best[0]) best = [total, name];
          }
        }
      }
      return best ? { minutes: best[0], detail: `via ${best[1]}`, source: this.name } : null;
    });
  }

  async route([lat, lon]: Origin, d: Destination): Promise<Route | null> {
    const q = new URLSearchParams({ fromPlace: `${lat},${lon}`, toPlace: `${d.lat},${d.lon}`,
      time: iso(nextDeparture(d.depart_at, this.now())) });
    if (d.mode === 'transit') q.set('arriveBy', 'true');
    else { q.set('directModes', d.mode === 'walk' ? 'WALK' : 'BIKE'); q.set('maxDirectTime', '7200'); }
    let data: Json;
    try {
      data = (await this.http.getJson(`${this.base}/api/v4/plan?${q}`)) as Json;
    } catch (e) {
      throw new TravelError(`Transitous did not answer: ${(e as Error).message}`);
    }
    const it: Json | undefined = (d.mode === 'transit' ? data.itineraries : data.direct)?.[0];
    if (!it) return null;
    // MOTIS llama START y END a los extremos que no son paradas.
    const stop = (x: Json | undefined) => (x?.name && x.name !== 'START' && x.name !== 'END' ? String(x.name) : '');
    const legs: Leg[] = (it.legs ?? []).map((l: Json) => ({
      mode: l.mode === 'WALK' ? 'walk' : l.mode === 'BIKE' ? 'bike' : 'transit',
      line: l.mode === 'WALK' || l.mode === 'BIKE' ? '' : String(l.routeShortName ?? ''),
      color: l.routeColor ? `#${String(l.routeColor).replace(/^#/, '')}` : null,
      from: stop(l.from), to: stop(l.to),
      minutes: Math.round(Number(l.duration ?? 0) / 60),
      points: legPoints(l),
    }));
    return { minutes: Math.round(Number(it.duration ?? 0) / 60), legs };
  }

  private async direct(origins: Origin[], d: Destination) {
    const out: (Trip | null)[] = [];
    let failures = 0;
    let last: unknown;
    for (const [lat, lon] of origins) {
      const q = new URLSearchParams({ fromPlace: `${lat},${lon}`, toPlace: `${d.lat},${d.lon}`,
        time: iso(nextDeparture(d.depart_at, this.now())),
        directModes: d.mode === 'walk' ? 'WALK' : 'BIKE', maxDirectTime: '7200' });
      try {
        const data = (await this.http.getJson(`${this.base}/api/v4/plan?${q}`)) as Json;
        const first = (data.direct ?? [])[0];
        out.push(first ? { minutes: first.duration / 60, detail: d.mode, source: this.name } : null);
      } catch (e) {
        failures++;
        last = e;
        out.push(null);
      }
    }
    if (origins.length && failures === origins.length) {
      throw new TravelError(`Transitous did not answer: ${(last as Error)?.message}`);
    }
    return out;
  }
}

export const GOOGLE_MATRIX = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
const GOOGLE_MODE = { transit: 'TRANSIT', walk: 'WALK', bike: 'BICYCLE' } as const;
const GOOGLE_BATCH = 100;

/** Routes API de Google con la clave de la persona. Cobra por elemento. */
export class GoogleProvider implements TravelProvider {
  name = 'google';
  constructor(private key: string, private http: Http = browserHttp, private now: () => Date = () => new Date()) {}

  async trips(origins: Origin[], d: Destination): Promise<(Trip | null)[]> {
    const mode = GOOGLE_MODE[d.mode];
    const headers = { 'X-Goog-Api-Key': this.key,
      'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,condition' };
    const out: (Trip | null)[] = origins.map(() => null);
    for (let start = 0; start < origins.length; start += GOOGLE_BATCH) {
      const batch = origins.slice(start, start + GOOGLE_BATCH);
      const body: Json = {
        origins: batch.map(([latitude, longitude]) => ({ waypoint: { location: { latLng: { latitude, longitude } } } })),
        destinations: [{ waypoint: { location: { latLng: { latitude: d.lat, longitude: d.lon } } } }],
        travelMode: mode,
      };
      if (mode === 'TRANSIT') body.arrivalTime = iso(nextDeparture(d.depart_at, this.now()));
      let elements: Json[];
      try {
        elements = (await this.http.postJson(GOOGLE_MATRIX, headers, body)) as Json[];
      } catch (e) {
        // Sin la clave en el mensaje: los errores se ven en pantalla.
        throw new TravelError(`Google Routes did not answer (${(e as Error).message.replace(this.key, '***')})`);
      }
      for (const el of elements) {
        if (el.condition === 'ROUTE_EXISTS' && el.duration) {
          out[start + el.originIndex] = { minutes: parseFloat(el.duration) / 60, detail: 'Google', source: this.name };
        }
      }
    }
    return out;
  }
}

export interface CachedTrip { minutes: number; detail: string; at: string }
export interface CachedRoute { route: Route | null; at: string }
/** Una parada desde la que se llega a un sitio: [lat, lon, minutos, nombre]. */
export type Stop = [number, number, number, string];
export interface CachedStops { stops: Stop[]; at: string }
export interface TravelCache {
  get(key: string): Promise<CachedTrip | CachedRoute | CachedStops | undefined>;
  put(key: string, value: CachedTrip | CachedRoute | CachedStops): Promise<void>;
  /** Opcionales: muchas claves en una sola transaccion. */
  getMany?(keys: string[]): Promise<(CachedTrip | CachedRoute | CachedStops | undefined)[]>;
  putMany?(entries: [string, CachedTrip | CachedRoute | CachedStops][]): Promise<void>;
}

/** Redondeo a 1/2000 de grado: unos 55 m de latitud y 40 de longitud. */
const roundCell = (x: number) => Math.round(x * 2000) / 2000;

/** Respuestas guardadas una semana: buscar dos veces no repite peticiones. */
export class CachedProvider implements TravelProvider {
  name: string;
  constructor(private inner: TravelProvider, private cache: TravelCache, private ttlDays = 7,
    private now: () => Date = () => new Date()) {
    this.name = inner.name;
  }

  private key(lat: number, lon: number, d: Destination) {
    return [this.name, d.mode, d.depart_at, roundCell(lat), roundCell(lon), roundCell(d.lat), roundCell(d.lon)].join('|');
  }

  async trips(origins: Origin[], d: Destination): Promise<(Trip | null)[]> {
    const limit = this.now().getTime() - this.ttlDays * 86_400_000;
    const out: (Trip | null)[] = [];
    const missing: number[] = [];
    const keys = origins.map(([lat, lon]) => this.key(lat, lon, d));
    const hits = this.cache.getMany ? await this.cache.getMany(keys) : null;
    for (const [i] of origins.entries()) {
      const hit = (hits ? hits[i] : await this.cache.get(keys[i])) as CachedTrip | undefined;
      if (hit && Date.parse(hit.at) >= limit) out.push({ minutes: hit.minutes, detail: hit.detail, source: this.name });
      else { out.push(null); missing.push(i); }
    }
    if (missing.length) {
      const fresh = await this.inner.trips(missing.map((i) => origins[i]), d);
      const writes: [string, CachedTrip][] = [];
      for (const [j, i] of missing.entries()) {
        const t = fresh[j];
        out[i] = t;
        if (t) writes.push([keys[i], { minutes: t.minutes, detail: t.detail, at: this.now().toISOString() }]);
      }
      if (this.cache.putMany) await this.cache.putMany(writes);
      else for (const [k, v] of writes) await this.cache.put(k, v);
    }
    return out;
  }

  async route(from: Origin, d: Destination): Promise<Route | null> {
    if (!this.inner.route) return null;
    // v2: los caminos guardados antes de corregir los trazos de Cercanias.
    const key = `route2|${this.key(from[0], from[1], d)}`;
    const hit = await this.cache.get(key) as CachedRoute | undefined;
    if (hit && Date.parse(hit.at) >= this.now().getTime() - this.ttlDays * 86_400_000) return hit.route;
    const route = await this.inner.route(from, d);
    await this.cache.put(key, { route, at: this.now().toISOString() });
    return route;
  }
}
