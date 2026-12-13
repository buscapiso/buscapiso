import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { emptyDerived, emptyListing, listingId, type FetchPage, type StoredListing } from '../engine/model';
import { fixture } from '../engine/testing';
import type { SearchEvent } from '../engine/pipeline';
import type { CityCandidate } from '../engine/geocode';
import { createBackend, HttpError, type BackendDeps } from './backend';
import { Db } from './db';

/** Un LockManager minimo compartido entre "pestañas". */
function fakeLocks(): LockManager {
  const held = new Set<string>();
  return {
    async request(name: string, opts: LockOptions, cb: (l: Lock | null) => Promise<unknown>) {
      if (held.has(name) && opts.ifAvailable) return cb(null);
      held.add(name);
      try { return await cb({ name, mode: 'exclusive' } as Lock); } finally { held.delete(name); }
    },
    async query() { return {}; },
  } as unknown as LockManager;
}

const roomgoOnly: FetchPage = async (req) => (/roomgo\.es\/barcelona\/piso-compartido-barcelona$/.test(req.url)
  ? { ok: true, html: fixture('roomgo_listado.html'), finalUrl: req.url, via: 'fetch' }
  : { ok: true, html: '<html>' + ' '.repeat(6000) + '</html>', finalUrl: req.url, via: 'fetch' });

async function setup(over: Partial<BackendDeps> = {}, factory = new IDBFactory()) {
  const db = await Db.open('t', factory);
  const b = createBackend({ db, fetchPage: () => roomgoOnly, fetchDirect: async () => '{"places":[]}',
    sleep: async () => {}, random: () => 0, travelFactory: () => null, locks: null,
    geoGet: async () => [{ lat: '41.39', lon: '2.16' }], now: () => new Date('2026-10-09T10:00:00Z'), ...over });
  return { db, b };
}
const until = (b: { subscribe: (f: (e: SearchEvent) => void) => () => void }) => new Promise<SearchEvent[]>((ok) => {
  const seen: SearchEvent[] = [];
  b.subscribe((e) => { seen.push(e); if (e.kind === 'done' || e.kind === 'error') ok(seen); });
});
const searchRooms = { name: 'Default', sources: ['roomgo'], household: { gender: 'any', no_live_in_owner: false },
  budget: { ideal_total: 400, max_total: 900 } };

async function withListings() {
  const s = await setup();
  await s.b.handle('PUT', '/api/profiles/Default', searchRooms);
  await s.b.handle('POST', '/api/searches', {});
  await until(s.b);
  return s;
}

describe('profiles', () => {
  it('creates an active default profile the first time', async () => {
    const { b } = await setup();
    expect(await b.handle('GET', '/api/profiles')).toEqual([{ name: 'Default', active: true }]);
    expect(await b.handle('GET', '/api/profiles/active')).toMatchObject({ name: 'Default', city: 'barcelona', listing_type: 'room' });
  });
  it('validates, activates and refuses to delete the active one', async () => {
    const { b } = await setup();
    await expect(b.handle('PUT', '/api/profiles/X', { name: 'Y' })).rejects.toMatchObject({ status: 400 });
    await expect(b.handle('PUT', '/api/profiles/X', { name: 'X', budget: { ideal_total: 900, max_total: 500 } }))
      .rejects.toMatchObject({ status: 422 });
    await b.handle('GET', '/api/profiles');
    await b.handle('PUT', '/api/profiles/Flat', { name: 'Flat', listing_type: 'flat' });
    expect(await b.handle('POST', '/api/profiles/Flat/activate')).toContainEqual({ name: 'Flat', active: true });
    await expect(b.handle('DELETE', '/api/profiles/Flat')).rejects.toMatchObject({ status: 409 });
    await b.handle('DELETE', '/api/profiles/Default');
    await expect(b.handle('GET', '/api/profiles/Default')).rejects.toMatchObject({ status: 404 });
  });
});

describe('listings', () => {
  const idealistaRoom = (): StoredListing => ({ ...emptyListing('idealista', '123', 'https://www.idealista.com/inmueble/123/'),
    id: listingId('idealista', '123'), city: 'barcelona', firstSeen: '', lastSeen: '', title: 'Habitación en Sants',
    description: 'Cut after 320 characters', price: 400, lat: 41.39, lon: 2.17, gender: 'mixed', genderConfirmed: true });
  it('reads a listing in full through the extension, saves it and scores it again', async () => {
    const urls: string[] = [];
    const page: FetchPage = async (req) => { urls.push(req.url); return { ok: true, html: fixture('idealista_ficha.html'), finalUrl: req.url, via: 'fetch' }; };
    const s = await setup({ fetchPage: () => page });
    const l = idealistaRoom();
    await s.db.put('listings', l);
    const r = await s.b.handle('POST', `/api/listings/${l.id}/full`) as { detail_read: boolean; description: string; reasons: string[] };
    expect(urls).toEqual(['https://www.idealista.com/inmueble/123/']);
    expect(r.detail_read).toBe(true);
    expect(r.description).not.toBe('Cut after 320 characters');
    expect(r.reasons.length).toBeGreaterThan(0);
    // Ya leida: no se vuelve a pedir.
    await s.b.handle('POST', `/api/listings/${l.id}/full`);
    expect(urls).toHaveLength(1);
  });
  it('says the extension is needed to read a listing in full', async () => {
    const s = await setup({ fetchPage: () => null });
    const l = idealistaRoom();
    await s.db.put('listings', l);
    await expect(s.b.handle('POST', `/api/listings/${l.id}/full`)).rejects.toMatchObject({ status: 409 });
  });
  it('draws the route from a listing to each destination, asking only once', async () => {
    let asked = 0;
    const route = { minutes: 19, legs: [{ mode: 'transit' as const, line: 'L1', color: '#CE1126', from: 'Sants', to: 'Espanya', minutes: 5, points: [] }] };
    const travel = { name: 'transitous', trips: async (o: [number, number][]) => o.map(() => null),
      route: async () => { asked++; return route; } };
    const s = await setup({ travelFactory: () => travel });
    await s.b.handle('PUT', '/api/profiles/Default', { ...searchRooms,
      destinations: [{ name: 'Work', lat: 41.39, lon: 2.17 }] });
    await s.b.handle('POST', '/api/searches', {});
    await until(s.b);
    const [l] = await s.b.handle('GET', '/api/listings') as { id: string }[];
    const url = `/api/listings/${encodeURIComponent(l.id)}/routes`;
    expect(await s.b.handle('GET', url)).toEqual([{ name: 'Work', route }]);
    await s.b.handle('GET', url);
    expect(asked).toBe(1);
  });
  it('a search stores listings and the list shows the ones that fit', async () => {
    const { b, db } = await withListings();
    const ls = await b.handle('GET', '/api/listings') as { id: string; portal: string; group: string; status: string }[];
    expect(ls.length).toBeGreaterThan(0);
    expect(ls.every((l) => l.portal === 'roomgo' && l.status === 'new')).toBe(true);
    expect((await db.all<StoredListing>('listings')).length).toBeGreaterThanOrEqual(ls.length);
  });
  it('status changes keep a history and the note', async () => {
    const { b } = await withListings();
    const [first] = await b.handle('GET', '/api/listings') as { id: string }[];
    await b.handle('PUT', `/api/listings/${first.id}/note`, { note: 'call Ana' });
    await b.handle('POST', `/api/listings/${first.id}/status`, { status: 'liked' });
    const d = await b.handle('POST', `/api/listings/${first.id}/status`, { status: 'contacted', note: 'sent a message' }) as
      { status: string; note: string; history: { status: string; note: string }[] };
    expect(d.status).toBe('contacted');
    expect(d.note).toBe('sent a message');
    expect(d.history.map((h) => [h.status, h.note])).toEqual([['liked', 'call Ana'], ['contacted', 'sent a message']]);
    expect(await b.handle('GET', '/api/listings?status=contacted')).toHaveLength(1);
    await expect(b.handle('POST', '/api/listings/nope/status', { status: 'liked' })).rejects.toMatchObject({ status: 404 });
    await expect(b.handle('POST', `/api/listings/${first.id}/status`, { status: 'bogus' })).rejects.toMatchObject({ status: 422 });
  });
  it('re-scoring only rewrites what the engine computes', async () => {
    const { b, db } = await withListings();
    const [first] = await b.handle('GET', '/api/listings') as { id: string }[];
    await b.handle('POST', `/api/listings/${first.id}/status`, { status: 'liked', note: 'mine' });
    const before = await db.all('listings');
    // Criterio imposible: nada encaja, pero lo que marcó la usuaria sigue a la vista.
    await b.handle('PUT', '/api/profiles/Default', { ...searchRooms, budget: { ideal_total: 10, max_total: 20 } });
    await b.handle('POST', '/api/searches', { from_cache: true });
    await until(b);
    expect(await db.all('listings')).toEqual(before);
    const ls = await b.handle('GET', '/api/listings') as { id: string; note: string; reasons: string[] }[];
    expect(ls.map((l) => l.id)).toEqual([first.id]);
    expect(ls[0].note).toBe('mine');
    expect(ls[0].reasons[0]).toMatch(/^no longer fits/);
  });
});

describe('searches', () => {
  it('a second tab cannot start a search while one runs', async () => {
    const locks = fakeLocks();
    const factory = new IDBFactory();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slow: FetchPage = async (req) => { await gate; return roomgoOnly(req); };
    const tab1 = await setup({ locks, fetchPage: () => slow }, factory);
    const tab2 = await setup({ locks }, factory);
    await tab1.b.handle('PUT', '/api/profiles/Default', searchRooms);
    await tab1.b.handle('POST', '/api/searches', {});
    await expect(tab2.b.handle('POST', '/api/searches', {})).rejects.toMatchObject({ status: 409 });
    await expect(tab1.b.handle('POST', '/api/searches', {})).rejects.toMatchObject({ status: 409 });
    const done = until(tab1.b);
    await new Promise((r) => setTimeout(r, 10));
    release();
    expect((await done).at(-1)!.kind).toBe('done');
  });
  it('replays the events so far to a late listener', async () => {
    const { b } = await withListings();
    const replay: SearchEvent[] = [];
    b.subscribe((e) => replay.push(e));
    expect(replay.at(-1)!.kind).toBe('done');
    expect(replay[0].kind).toBe('stage');
  });
});

describe('settings', () => {
  it('keeps keys in the browser and only reports whether they exist', async () => {
    const { b } = await setup();
    await expect(b.handle('PUT', '/api/settings', { travel_provider: 'google' })).rejects.toMatchObject({ status: 422 });
    const s = await b.handle('PUT', '/api/settings', { travel_provider: 'google', google_key: ' K ' });
    expect(s).toEqual({ travel_provider: 'google', has_google_key: true, motis_url: 'https://api.transitous.org' });
    await expect(b.handle('PUT', '/api/settings', { motis_url: 'ftp://x' })).rejects.toMatchObject({ status: 422 });
    const ai = await b.handle('PUT', '/api/ai', { provider: 'anthropic', key: 'sk', model: 'claude-haiku-5-5' });
    expect(ai).toMatchObject({ provider: 'anthropic', has_key: true, model: 'claude-haiku-5-5' });
    expect(JSON.stringify(ai)).not.toContain('sk"');
  });
  it('moves the old "about you" text into the profile description, once', async () => {
    const { b, db } = await setup();
    await db.put('settings', 'Ana, 27, nurse', 'ai_about_me');
    expect(await b.handle('GET', '/api/profiles/active')).toMatchObject({ description: 'Ana, 27, nurse' });
    expect(await db.get('settings', 'ai_about_me')).toBeUndefined();
    expect(await b.handle('GET', '/api/ai')).not.toHaveProperty('about_me');
  });
  it('writes drafts with the profile description', async () => {
    const seen: string[] = [];
    const ai = { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 },
      text: async (_s: string, user: string) => { seen.push(user); return 'Hola'; }, json: async () => ({}) };
    const { b, db } = await setup({ aiFactory: () => ai as never });
    await b.handle('PUT', '/api/ai', { provider: 'anthropic', key: 'k' });
    await b.handle('PUT', '/api/profiles/Default', { name: 'Default', description: 'Quiet person with a cat' });
    const l = { ...emptyListing('roomgo', '1', 'https://x/1'), id: listingId('roomgo', '1'), city: 'barcelona',
      firstSeen: '2026-10-09', lastSeen: '2026-10-09' };
    await db.put('listings', l);
    expect(await b.handle('POST', `/api/listings/${l.id}/draft`)).toEqual({ text: 'Hola' });
    expect(seen[0]).toContain('Quiet person with a cat');
  });
  it('validates the schedule and turns notifications on with a random topic', async () => {
    const { b } = await setup();
    await expect(b.handle('PUT', '/api/schedule', { hours: 1, from: '08:00', to: '23:00' })).rejects.toMatchObject({ status: 422 });
    expect(await b.handle('PUT', '/api/schedule', { hours: 6, from: '09:00', to: '22:00' })).toMatchObject({ hours: 6, from: '09:00' });
    const n = await b.handle('PUT', '/api/notify', { enabled: true, min_score: 70 }) as { topic: string; min_score: number };
    expect(n.topic).toMatch(/^buscapiso-/);
    expect(n.min_score).toBe(70);
    await expect(b.handle('PUT', '/api/notify', { server: 'nope' })).rejects.toBeInstanceOf(HttpError);
  });
  it('answers 404 for routes the desktop app had and the web does not', async () => {
    const { b } = await setup();
    await expect(b.handle('POST', '/api/quit')).rejects.toMatchObject({ status: 404 });
  });
});

describe('listing types', () => {
  it('keeps listings of the other type in the list, so the screen can count them', async () => {
    const { b, db } = await withListings();
    const other: StoredListing = { ...((await db.all<StoredListing>('listings'))[0]), id: 'flat1', sourceId: 'flat1', type: 'flat' };
    await db.put('listings', other);
    await b.handle('POST', '/api/searches', { from_cache: true });
    await until(b);
    const ls = await b.handle('GET', '/api/listings') as { id: string; type: string }[];
    expect(ls.some((l) => l.id === 'flat1' && l.type === 'flat')).toBe(true);
  });
});

describe('cities', () => {
  const granadaPages: Record<string, string> = {
    'https://www.fotocasa.es/es/alquiler/viviendas/granada-capital/todas-las-zonas/l': 'fotocasa_granada_ciudad.html',
    'https://www.habitaclia.com/alquiler/viviendas/granada-provincia/granada-capital/s': 'habitaclia_granada_ciudad.html',
  };
  const portals: FetchPage = async (req) => (granadaPages[req.url]
    ? { ok: true, html: fixture(granadaPages[req.url]), finalUrl: req.url, via: 'fetch' }
    : { ok: false, reason: 'blocked' });
  const nominatim = async (url: string) => (url.includes('featureType=settlement')
    ? [{ lat: '37.17', lon: '-3.59', name: 'Granada', boundingbox: ['37.13', '37.22', '-3.65', '-3.55'],
      address: { city: 'Granada', province: 'Granada', state: 'Andalucía' } }]
    : [{ lat: '37.18', lon: '-3.60' }]);
  const settle = async (b: { handle: (m: string, u: string) => Promise<unknown> }) => {
    for (;;) {
      const d = await b.handle('GET', '/api/cities/discover') as { running: boolean };
      if (!d.running) return d as unknown;
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  it('finds a city, sets it up through the extension and moves the profile there', async () => {
    let closed = 0;
    const { b } = await setup({ fetchPage: () => portals, geoGet: nominatim, onStop: async () => { closed++; } });
    const [granada] = await b.handle('GET', '/api/cities/search?q=Granada') as CityCandidate[];
    expect(granada).toMatchObject({ name: 'Granada', province: 'Granada' });
    expect(await b.handle('POST', '/api/cities/discover', granada)).toEqual({ running: true });
    const done = await settle(b) as { result: { city: { city: string; areas: number } }; error: string | null; log: string[] };
    expect(done.error).toBeNull();
    expect(done.result.city).toMatchObject({ city: 'granada-granada' });
    expect(done.result.city.areas).toBeGreaterThan(5);
    expect(closed).toBe(1);
    await b.handle('POST', '/api/cities/use', { city: 'granada-granada' });
    expect(await b.handle('GET', '/api/profiles/active')).toMatchObject({ city: 'granada-granada' });
    const cities = await b.handle('GET', '/api/cities') as { active: { name: string }; saved: { city: string }[] };
    expect(cities.active.name).toBe('Granada');
    expect(cities.saved.map((c) => c.city)).toEqual(['barcelona', 'granada-granada']);
    expect((await b.handle('GET', '/api/neighbourhoods') as { names: string[] }).names).toContain('Centro');
  });
  it('looks a place up in the city a description names, not inside this one', async () => {
    const urls: string[] = [];
    const { b } = await setup({ geoGet: async (u) => { urls.push(u); return [{ display_name: 'x', lat: '40.4', lon: '-3.7' }]; } });
    await b.handle('GET', '/api/geocode?q=Calle%20Menorca&city=Madrid');
    await b.handle('GET', '/api/geocode?q=Calle%20Menorca&city=Barcelona');
    expect(new URL(urls[0]).searchParams.get('q')).toBe('Calle Menorca, Madrid, España');
    expect(urls[0]).not.toContain('bounded');
    expect(urls[1]).toContain('bounded=1');
  });
  it('uses the built-in Barcelona without asking the portals', async () => {
    const { b } = await setup({ fetchPage: () => { throw new Error('should not fetch'); } });
    await b.handle('POST', '/api/cities/discover', { name: 'Barcelona', province: 'Barcelona', lat: 41.38, lon: 2.17, box: [0, 0, 0, 0] });
    expect(await settle(b)).toMatchObject({ result: { city: { city: 'barcelona' } } });
  });
  it('needs the extension to set up a new city, and refuses an unknown one in a profile', async () => {
    const { b } = await setup({ fetchPage: () => null });
    await expect(b.handle('POST', '/api/cities/discover', { name: 'Granada', province: 'Granada', lat: 37, lon: -3, box: [0, 0, 0, 0] }))
      .rejects.toMatchObject({ status: 409 });
    await expect(b.handle('PUT', '/api/profiles/Default', { name: 'Default', city: 'atlantis' })).rejects.toMatchObject({ status: 422 });
  });
});

describe('welcome', () => {
  it('shows the first steps only to someone new, until they finish or skip them', async () => {
    const { b } = await setup();
    expect(await b.handle('GET', '/api/welcome')).toEqual({ show: true });
    await b.handle('PUT', '/api/welcome', {});
    expect(await b.handle('GET', '/api/welcome')).toEqual({ show: false });
  });
  it('is not shown to someone who already has places set', async () => {
    const { b } = await setup();
    await b.handle('PUT', '/api/profiles/Default', { ...searchRooms,
      destinations: [{ name: 'Work', lat: 41.39, lon: 2.16 }] });
    expect(await b.handle('GET', '/api/welcome')).toEqual({ show: false });
  });
});

describe('contact list', () => {
  async function withTwo(over: Partial<BackendDeps> = {}) {
    const s = await setup(over);
    for (const n of ['1', '2']) {
      const l = { ...emptyListing('roomgo', n, `https://roomgo.es/${n}`), id: listingId('roomgo', n), city: 'barcelona',
        title: `Room ${n}`, price: 400, neighbourhood: 'Gràcia', description: 'Bonita habitación', firstSeen: '2026-10-09', lastSeen: '2026-10-09' };
      await s.db.put('listings', l);
      await s.db.put('derived', { ...emptyDerived(l.id), group: 'accepted', ask: ['pets'], travel: { Work: 20 },
        aiFacts: [{ label: 'Bills', value: 'included', used: true }] });
    }
    return { ...s, ids: [listingId('roomgo', '1'), listingId('roomgo', '2')] };
  }
  type State = { template: string; has_ai: boolean; items: { id: string; text: string; source: string; sent_at: string | null;
    listing: { title: string; status: string; url: string } }[] };

  it('adds listings once, fills the template and keeps edits', async () => {
    const { b, ids } = await withTwo();
    await b.handle('POST', '/api/contact/add', { ids: [...ids, ids[0], 'nope'] });
    let st = await b.handle('GET', '/api/contact') as State;
    expect(st.items.map((x) => x.id)).toEqual(ids);
    expect(st.has_ai).toBe(false);
    expect(st.items[0].listing).toMatchObject({ title: 'Room 1', status: 'new', url: 'https://roomgo.es/1' });

    await expect(b.handle('POST', '/api/contact/write', { mode: 'template' })).rejects.toMatchObject({ status: 422 });
    await b.handle('PUT', '/api/contact/template', { template: 'Hola, me interesa {title}. {questions}' });
    await b.handle('PUT', `/api/contact/items/${ids[1]}`, { text: 'Mi propio texto' });
    const w = await b.handle('POST', '/api/contact/write', { mode: 'template', lang: 'es' }) as State & { written: number };
    expect(w.written).toBe(1);
    expect(w.items[0]).toMatchObject({ text: 'Hola, me interesa Room 1. ¿Se admiten mascotas?', source: 'template' });
    expect(w.items[1]).toMatchObject({ text: 'Mi propio texto', source: 'edited' });

    st = await b.handle('DELETE', `/api/contact/items/${ids[1]}`) as State;
    expect(st.items.map((x) => x.id)).toEqual([ids[0]]);
  });

  it('marks a listing contacted and keeps what was sent in its history', async () => {
    const { b, ids } = await withTwo();
    await b.handle('POST', '/api/contact/add', { ids });
    await b.handle('POST', `/api/listings/${ids[1]}/status`, { status: 'visit_scheduled' });
    await b.handle('POST', `/api/contact/items/${ids[0]}/sent`, { text: 'Hola, ¿sigue libre?' });
    await b.handle('POST', `/api/contact/items/${ids[1]}/sent`, {});
    const one = await b.handle('GET', `/api/listings/${ids[0]}`) as { status: string; history: { status: string; message?: string }[] };
    expect(one.status).toBe('contacted');
    expect(one.history.at(-1)).toMatchObject({ status: 'contacted', message: 'Hola, ¿sigue libre?' });
    // Ya iba mas lejos: no vuelve atras.
    expect((await b.handle('GET', `/api/listings/${ids[1]}`) as { status: string }).status).toBe('visit_scheduled');
    let st = await b.handle('GET', '/api/contact') as State;
    expect(st.items.every((x) => x.sent_at === '2026-10-09T10:00:00.000Z')).toBe(true);
    st = await b.handle('POST', '/api/contact/clear-sent') as State;
    expect(st.items).toEqual([]);
    await expect(b.handle('POST', `/api/contact/items/${ids[0]}/sent`, {})).rejects.toMatchObject({ status: 404 });
  });

  it('writes with the AI, telling it what the listing says and what to ask', async () => {
    const users: string[] = [];
    const ai = { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 }, text: async () => 'x',
      json: async (_s: string, user: string) => {
        users.push(user);
        return { messages: [...user.matchAll(/<listing id="(\d+)">/g)].map((m) => ({ id: m[1], message: `Hola ${m[1]}` })) };
      } };
    const { b, ids } = await withTwo({ aiFactory: () => ai as never });
    await b.handle('PUT', '/api/ai', { provider: 'anthropic', key: 'k' });
    await b.handle('PUT', '/api/profiles/Default', { name: 'Default', description: 'Ana, enfermera' });
    await b.handle('POST', '/api/contact/add', { ids });
    const w = await b.handle('POST', '/api/contact/write', { mode: 'ai' }) as State & { written: number; error: string };
    expect(w.has_ai).toBe(true);
    expect(w.written).toBe(2);
    expect(w.items.map((x) => [x.text, x.source])).toEqual([['Hola 0', 'ai'], ['Hola 1', 'ai']]);
    expect(users[0]).toContain('Ana, enfermera');
    expect(users[0]).toContain('Ask about: pets');
    expect(users[0]).toContain('Already stated, do not ask: Bills: included');
    // Reescribir uno solo.
    await b.handle('POST', '/api/contact/write', { mode: 'ai', ids: [ids[1]] });
    expect(users).toHaveLength(2);
    expect(users[1].match(/<listing id=/g)).toHaveLength(1);
  });

  it('reads back a chat reply for the listings in the prompt', async () => {
    const { b, ids } = await withTwo();
    await b.handle('POST', '/api/contact/add', { ids });
    await expect(b.handle('POST', '/api/contact/paste', { text: '{}' })).rejects.toMatchObject({ status: 422 });
    const p = await b.handle('POST', '/api/contact/prompt') as { prompt: string; count: number };
    expect(p.count).toBe(2);
    expect(p.prompt).toContain('<listing id="2">');
    await expect(b.handle('POST', '/api/contact/paste', { text: 'sin json' })).rejects.toMatchObject({ status: 422 });
    const w = await b.handle('POST', '/api/contact/paste',
      { text: '```json\n{"messages": [{"id": "2", "message": "Hola dos"}]}\n```' }) as State & { written: number; missing: number };
    expect([w.written, w.missing]).toEqual([1, 1]);
    expect(w.items.map((x) => x.text)).toEqual(['', 'Hola dos']);
    // El siguiente prompt solo lleva el que falta.
    expect((await b.handle('POST', '/api/contact/prompt') as { count: number }).count).toBe(1);
  });

  it('drafts a single message with what the listing leaves open', async () => {
    const seen: string[] = [];
    const ai = { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 },
      text: async (_s: string, user: string) => { seen.push(user); return 'Hola'; }, json: async () => ({}) };
    const { b, ids } = await withTwo({ aiFactory: () => ai as never });
    await b.handle('PUT', '/api/ai', { provider: 'anthropic', key: 'k' });
    await b.handle('PUT', '/api/contact/template', { template: 'Soy Ana.' });
    expect(await b.handle('POST', `/api/listings/${ids[0]}/draft`)).toEqual({ text: 'Hola' });
    expect(seen[0]).toContain('Ask about: pets');
    expect(seen[0]).toContain('<template>\nSoy Ana.\n</template>');
  });

  it('introduces you with "about you", or with the search description when it is empty', async () => {
    const users: string[] = [];
    const ai = { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 },
      text: async (_s: string, user: string) => { users.push(user); return 'Hola'; }, json: async () => ({}) };
    const { b, ids } = await withTwo({ aiFactory: () => ai as never });
    await b.handle('PUT', '/api/ai', { provider: 'anthropic', key: 'k' });
    await b.handle('PUT', '/api/profiles/Default', { name: 'Default', description: 'Busco habitación tranquila' });
    await b.handle('POST', `/api/listings/${ids[0]}/draft`);
    expect(users[0]).toContain('<me>\nBusco habitación tranquila\n</me>');
    const st = await b.handle('PUT', '/api/contact/about', { about: 'Ana, enfermera, sin mascotas' }) as State & { about: string };
    expect(st).toMatchObject({ about: 'Ana, enfermera, sin mascotas', profile_description: 'Busco habitación tranquila' });
    await b.handle('POST', `/api/listings/${ids[0]}/draft`);
    expect(users[1]).toContain('<me>\nAna, enfermera, sin mascotas\n</me>');
  });
});

describe('safety', () => {
  it('refuses to apply an import while a search runs', async () => {
    const { b } = await withListings();
    const file = JSON.stringify({ format: 'buscapiso', version: 1, kind: 'share', exportedAt: 'x',
      summary: { city: 'barcelona', types: ['room'], count: 0, sources: [], searchedFrom: null, searchedTo: null }, listings: [] });
    const { token } = await b.handle('POST', '/api/data/import/preview', { text: file }) as { token: string };
    await b.handle('POST', '/api/searches', {});
    await expect(b.handle('POST', '/api/data/import/apply', { token })).rejects.toMatchObject({ status: 409 });
    await until(b);
  });
  it('concurrent note and status updates keep both', async () => {
    const { b } = await withListings();
    const id = ((await b.handle('GET', '/api/listings')) as { id: string }[])[0]?.id;
    expect(id).toBeTruthy();
    await Promise.all([b.handle('PUT', `/api/listings/${id}/note`, { note: 'hello' }),
      b.handle('POST', `/api/listings/${id}/status`, { status: 'liked' })]);
    const d = await b.handle('GET', `/api/listings/${id}`) as { note: string; status: string };
    expect(d).toMatchObject({ note: 'hello', status: 'liked' });
  });
});

describe('price history', () => {
  it('a listing seen again at another price keeps the change and shows it', async () => {
    const { b, db } = await withListings();
    const [first] = await b.handle('GET', '/api/listings') as { id: string; price: number }[];
    const stored = (await db.get<StoredListing>('listings', first.id))!;
    await db.put('listings', { ...stored, price: first.price + 50 });
    await b.handle('POST', '/api/searches', {});
    await until(b);
    const l = await b.handle('GET', `/api/listings/${first.id}`) as { price: number; price_change: { from: number; to: number; at: string } };
    expect(l.price_change).toEqual({ at: '2026-10-09T10:00:00.000Z', from: first.price + 50, to: first.price });
    expect(await b.handle('GET', `/api/listings/${first.id}`)).toMatchObject({ reasons: expect.arrayContaining([expect.stringMatching(/^price dropped 50 €/)]) });
  });
});

describe('portal health', () => {
  it('a search records what each portal gave, and the route lists it', async () => {
    const { b } = await withListings();
    const rows = await b.handle('GET', '/api/portals/health') as { portal: string; listings: number; lastOk: string | null; error: string | null }[];
    const roomgo = rows.find((r) => r.portal === 'roomgo')!;
    expect(roomgo).toMatchObject({ lastOk: '2026-10-09T10:00:00.000Z', error: null });
    expect(roomgo.listings).toBeGreaterThan(0);
    // Los que no devolvieron nada lo dicen, no se quedan callados.
    expect(rows.filter((r) => r.portal !== 'roomgo').every((r) => r.lastOk === null && r.error)).toBe(true);
  });
});

describe('visits in the contact state', () => {
  it('lists the listings with a scheduled visit', async () => {
    const { b } = await withListings();
    const [first] = await b.handle('GET', '/api/listings') as { id: string; title: string }[];
    expect(((await b.handle('GET', '/api/contact')) as { visits: unknown[] }).visits).toEqual([]);
    await b.handle('POST', `/api/listings/${first.id}/status`, { status: 'visit_scheduled' });
    const { visits } = await b.handle('GET', '/api/contact') as { visits: { id: string; title: string }[] };
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ id: first.id, title: first.title });
  });
});

describe('multi-client isolation', () => {
  it('keeps statuses, notes, scores, and contact queues completely separate per profile', async () => {
    const { b } = await withListings();
    const [first, second] = await b.handle('GET', '/api/listings') as { id: string }[];
    // Perfil Default oculta el primero, da like al segundo y mete el segundo en su cola de contacto.
    await b.handle('POST', `/api/listings/${first.id}/status`, { status: 'hidden', note: 'too far for Default' });
    await b.handle('POST', `/api/listings/${second.id}/status`, { status: 'liked', note: 'great for Default' });
    await b.handle('POST', '/api/contact/add', { ids: [second.id] });
    await b.handle('PUT', '/api/contact/about', { about: 'Soy Default' });

    // Creamos un segundo cliente (Mateo) y lo activamos: se puntua solo sin arrastrar estados ni cola de Default.
    await b.handle('PUT', '/api/profiles/Mateo', { ...searchRooms, name: 'Mateo', description: 'Estudiante de máster' });
    await b.handle('POST', '/api/profiles/Mateo/activate');

    const mateoListings = await b.handle('GET', '/api/listings') as { id: string; status: string; note: string }[];
    const mFirst = mateoListings.find((x) => x.id === first.id)!;
    const mSecond = mateoListings.find((x) => x.id === second.id)!;
    expect(mFirst).toMatchObject({ status: 'new', note: '' });
    expect(mSecond).toMatchObject({ status: 'new', note: '' });

    const mateoContact = await b.handle('GET', '/api/contact') as { items: unknown[]; about: string; profile_name: string };
    expect(mateoContact.items).toEqual([]);
    expect(mateoContact.about).toBe('');
    expect(mateoContact.profile_name).toBe('Mateo');

    // Lo que marca Mateo tampoco ensucia Default.
    await b.handle('POST', `/api/listings/${first.id}/status`, { status: 'liked', note: 'perfect for Mateo' });
    await b.handle('POST', '/api/profiles/Default/activate');
    expect(await b.handle('GET', `/api/listings/${first.id}`)).toMatchObject({ status: 'hidden', note: 'too far for Default' });
    expect(await b.handle('GET', `/api/listings/${second.id}`)).toMatchObject({ status: 'liked', note: 'great for Default' });
    expect(((await b.handle('GET', '/api/contact')) as { items: unknown[]; about: string }).about).toBe('Soy Default');
    expect(((await b.handle('GET', '/api/contact')) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('renames a profile and moves its states, derived scores, and contact settings', async () => {
    const { b } = await withListings();
    const [first] = await b.handle('GET', '/api/listings') as { id: string }[];
    await b.handle('POST', `/api/listings/${first.id}/status`, { status: 'liked', note: 'keep me' });
    await b.handle('POST', '/api/contact/add', { ids: [first.id] });
    await b.handle('PUT', '/api/contact/role', { role: 'client', agent_intro: 'Soy Laura, de Agencia X' });

    const list = await b.handle('POST', '/api/profiles/Default/rename', { to: 'Lucía' }) as { name: string; active: boolean }[];
    expect(list).toEqual([{ name: 'Lucía', active: true }]);
    expect(await b.handle('GET', `/api/listings/${first.id}`)).toMatchObject({ status: 'liked', note: 'keep me' });
    expect(await b.handle('GET', '/api/contact')).toMatchObject({
      profile_name: 'Lucía', role: 'client', agent_intro: 'Soy Laura, de Agencia X',
    });
    expect(((await b.handle('GET', '/api/contact')) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('reports live per-profile counts in /api/profiles/overview and updates all profiles in one crawl', async () => {
    let fetchCalls = 0;
    const counting: FetchPage = async (req) => { fetchCalls++; return roomgoOnly(req); };
    const { b } = await setup({ fetchPage: () => counting });
    await b.handle('PUT', '/api/profiles/Default', { ...searchRooms, name: 'Default', budget: { ideal_total: 400, max_total: 600 } });
    await b.handle('PUT', '/api/profiles/Mateo', { ...searchRooms, name: 'Mateo', budget: { ideal_total: 500, max_total: 900 } });

    await b.handle('POST', '/api/searches', { all_profiles: true });
    await until(b);
    const once = fetchCalls;
    expect(once).toBeGreaterThan(0);

    const overview = await b.handle('GET', '/api/profiles/overview') as { name: string; active: boolean; counts: { new: number } }[];
    expect(overview.map((x) => x.name)).toEqual(['Default', 'Mateo']);
    expect(overview.find((x) => x.name === 'Mateo')!.counts.new).toBeGreaterThan(0);
    // Activar Mateo ya tiene sus puntuaciones listas sin volver a rastrear.
    await b.handle('POST', '/api/profiles/Mateo/activate');
    expect(((await b.handle('GET', '/api/listings')) as unknown[]).length).toBeGreaterThan(0);
    expect(fetchCalls).toBe(once);
  });

  it('uses third-person agent prompt when role is client, and validates AI base_url', async () => {
    const systems: string[] = [];
    const users: string[] = [];
    const fakeAI = {
      name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 },
      text: async (s: string, u: string) => { systems.push(s); users.push(u); return 'Hola'; },
      json: async <T>() => ({} as T),
    };
    const { b } = await setup({ aiFactory: () => fakeAI });
    await b.handle('PUT', '/api/profiles/Default', { ...searchRooms, description: 'Chico estudiante de 22 años' });
    await b.handle('PUT', '/api/ai', { provider: 'openai_compat', base_url: 'https://api.openai.com/v1', model: 'm', key: 'k' });
    await expect(b.handle('PUT', '/api/ai', { base_url: 'http://evil.example/v1' })).rejects.toMatchObject({ status: 422 });
    await expect(b.handle('POST', '/api/ai/models', { base_url: 'http://localhost.evil.com/v1' })).rejects.toMatchObject({ status: 422 });
    await b.handle('POST', '/api/searches', {});
    await until(b);
    const [first] = await b.handle('GET', '/api/listings') as { id: string }[];
    await b.handle('PUT', '/api/contact/role', { role: 'client', agent_intro: 'Laura, asesora de alojamiento' });
    await b.handle('POST', `/api/listings/${first.id}/draft`);
    expect(systems[0]).toMatch(/third person/i);
    expect(users[0]).toContain('<agent>\nLaura, asesora de alojamiento\n</agent>');
    expect(users[0]).toContain('<client>\nChico estudiante de 22 años\n</client>');
  });
});
