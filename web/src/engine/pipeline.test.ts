import { SOURCES } from './sources';
import { describe, expect, it } from 'vitest';
import { factsKey, listingFacts, type AICache, type ListingFacts } from './ai/extract';
import { AIError, ClaudeProvider, type AIProvider } from './ai/providers';
import { Geocoder, streetName } from './geocode';
import { emptyListing, type Derived, type FetchPage, type StoredListing } from './model';
import { ownWishes, rescore, runSearch, type Deps, type PipelineStore, type SearchEvent } from './pipeline';
import { parseProfile } from './profiles';
import { fixture } from './testing';
import { TravelError, type TravelProvider } from './travel';

import { collect, deps, extension, memoryStore, profile } from './pipeline.helpers';

describe('rescore', () => {
  const work = { name: 'Work', lat: 41.3851, lon: 2.1734, max_minutes: 60 };
  async function stored() {
    const { d, mem } = deps();
    await runSearch(profile({ sources: ['fotocasa'] }), d, collect().emit);
    return [...mem.listings.values()];
  }
  it('falls back to estimates, with a warning, when the travel provider is down', async () => {
    const down: TravelProvider = { name: 'transitous', trips: async () => { throw new TravelError('offline'); } };
    const { events, emit } = collect();
    const ds = await rescore(await stored(), profile({ destinations: [work] }), { travel: down, ai: null,
      aiCache: { get: async () => undefined, put: async () => {} }, now: () => new Date('2026-10-09T10:00:00Z') }, new Set(), emit);
    expect(ds.filter((x) => x.travel.Work !== undefined).length).toBeGreaterThan(0);
    expect(ds.every((x) => x.travelSource === '' || x.travelSource === 'estimate')).toBe(true);
    expect(events.some((e) => e.kind === 'warning' && e.message.includes('did not answer'))).toBe(true);
  });
  it('uses real times when the provider answers and says so', async () => {
    const fast: TravelProvider = { name: 'transitous', trips: async (o) => o.map(() => ({ minutes: 12, detail: 'via L3', source: 'transitous' })) };
    const ds = await rescore(await stored(), profile({ destinations: [work] }), { travel: fast, ai: null,
      aiCache: { get: async () => undefined, put: async () => {} }, now: () => new Date() }, new Set());
    const placed = ds.filter((x) => x.travel.Work !== undefined);
    expect(placed.every((x) => x.travel.Work === 12 && x.routes.Work === 'via L3' && x.travelSource === 'transitous')).toBe(true);
  });
  it('applies AI facts to the score without touching the stored listing', async () => {
    const ls = await stored();
    const facts: ListingFacts = listingFacts.parse({ household_gender: 'mixed', bills_included: true, bills_eur_min: null, bills_eur_max: null, owner_lives_in: null, smoking_allowed: null, exterior: null,
      couples_allowed: null, visitors_allowed: null, seasonal_or_short_let: true, min_stay_months: null, roommates: null,
      roommates_age_range: null, roommates_occupation: null, available_from: null, summary: 'ok', pros: [], cons: [], red_flags: ['check'],
      wishes_met: [], wishes_missed: [] });
    const cache: AICache = { get: async () => facts, put: async () => {} };
    const copy = structuredClone(ls);
    const ds = await rescore(ls, profile({ crawl: { ai_listings: 5 } }), { travel: null, ai: new ClaudeProvider('k'), aiCache: cache,
      now: () => new Date() }, new Set());
    const withAi = ds.filter((x) => x.summary === 'ok');
    expect(withAi.length).toBeGreaterThan(0);
    expect(withAi[0].reasons.some((r) => r.startsWith('AI: looks like a short'))).toBe(true);
    expect(ls).toEqual(copy);
  });

  const FACTS: ListingFacts = listingFacts.parse({ household_gender: 'mixed', bills_included: null, bills_eur_min: null, bills_eur_max: null, owner_lives_in: null, smoking_allowed: null, exterior: null,
    couples_allowed: null, visitors_allowed: null, seasonal_or_short_let: null, min_stay_months: null, roommates: null,
    roommates_age_range: null, roommates_occupation: null, available_from: null, summary: 'read', pros: [], cons: [], red_flags: [],
    wishes_met: [], wishes_missed: [] });
  const noCache: AICache = { get: async () => undefined, put: async () => {} };
  /** Contesta a cada lote con los hechos que da `answer` para cada anuncio. */
  function fakeAI(answer: (n: number, title: string) => Promise<ListingFacts>, prompts: string[] = []): AIProvider {
    let n = 0;
    return { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 }, text: async () => '',
      json: (async (_s: string, user: string, schema: { parse(x: unknown): unknown }) => {
        prompts.push(user);
        const call = n++;
        const tags = [...user.matchAll(/<listing id="(\d+)">\nTitle: ([^\n]*)/g)];
        const listings = [];
        for (const [, id, title] of tags) listings.push({ ...(await answer(call, title)), id });
        return schema.parse({ listings });
      }) as AIProvider['json'] };
  }
  const place = { lat: 41.3851, lon: 2.1734 };
  const room = (id: string, o: Partial<StoredListing>): StoredListing => ({ ...emptyListing('fotocasa', id, `https://x/${id}`),
    id: `fotocasa:${id}`, city: 'barcelona', firstSeen: '', lastSeen: '', ...place, approximateLocation: false,
    gender: 'mixed', genderConfirmed: true, ...o });
  const tight = (crawl: object = { ai_listings: 30 }) => profile({ budget: { ideal_total: 400, max_total: 500 },
    destinations: [{ name: 'Work', lat: 41.39, lon: 2.17, max_minutes: 60 }], crawl });

  it('leaves out listings your searches stopped finding two weeks before the latest one', async () => {
    const ls = [room('fresh', { title: 'Fresh', price: 420, lastSeen: '2026-12-10T10:00:00Z' }),
      room('week', { title: 'Week', price: 420, lastSeen: '2026-12-01T10:00:00Z' }),
      room('gone', { title: 'Gone', price: 420, lastSeen: '2026-11-20T10:00:00Z' })];
    // Hoy da igual: se mide desde la ultima busqueda, asi que volver tras un mes y repuntuar no lo vacia todo.
    const ds = await rescore(ls, tight(), { travel: null, ai: null, aiCache: noCache, now: () => new Date('2027-02-01T00:00:00Z') },
      new Set());
    const by = (id: string) => ds.find((d) => d.id === `fotocasa:${id}`)!;
    expect(by('fresh').group).not.toBe('rejected');
    expect(by('week').group).not.toBe('rejected');
    expect(by('gone')).toMatchObject({ group: 'rejected', rejectReason: 'not found by your searches for 20 days, probably let' });
  });
  it('counts the two weeks per portal and type, so a blocked portal does not look let', async () => {
    const ls = [room('fresh', { title: 'Fresh', price: 420, lastSeen: '2026-12-10T10:00:00Z' }),
      room('idea', { title: 'Idea', price: 420, source: 'idealista', lastSeen: '2026-11-20T10:00:00Z' })];
    const ds = await rescore(ls, tight(), { travel: null, ai: null, aiCache: noCache, now: () => new Date('2026-12-11T00:00:00Z') },
      new Set());
    expect(ds.find((d) => d.id === 'fotocasa:idea')!.group).not.toBe('rejected');
  });
  it('stops at once when cancelled, before the AI and travel', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(rescore([room('a', { title: 'A', price: 420 })], tight(),
      { travel: null, ai: null, aiCache: noCache, now: () => new Date('2026-12-11T00:00:00Z'), signal: ctl.signal }, new Set()))
      .rejects.toBeTruthy();
  });
  it('reads bills written in the description and says where the figure came from', async () => {
    const ds = await rescore([room('a', { title: 'A', price: 420, description: 'Precio 420€ + gastos a parte (50-100€/mes)' })],
      tight(), { travel: null, ai: null, aiCache: noCache, now: () => new Date() }, new Set());
    expect(ds[0].reasons).toContain('420 € + ~75 € bills (from the description) = 495 € a month (-11)');
  });
  it('lets the AI rescue a listing whose only problem was a hidden fact, before travel times', async () => {
    const prompts: string[] = [];
    const ai = fakeAI(async () => ({ ...FACTS, bills_included: true }), prompts);
    const origins: number[] = [];
    const travel: TravelProvider = { name: 'transitous', trips: async (o) => { origins.push(o.length); return o.map(() => ({ minutes: 20, detail: '', source: 'transitous' })); } };
    const ls = [room('a', { title: 'Hidden bills', price: 470 }), room('b', { title: 'Too dear', price: 900 })];
    const ds = await rescore(ls, tight(), { travel, ai, aiCache: noCache, now: () => new Date() }, new Set());
    // 470 + 55 supuestos pasa del maximo; con gastos incluidos, no.
    expect(ds.find((d) => d.id === 'fotocasa:a')!.group).toBe('accepted');
    // El alquiler solo ya pasa del maximo: la IA no lo puede arreglar y no se le pregunta.
    expect(prompts.join('')).toContain('Hidden bills');
    expect(prompts.join('')).not.toContain('Too dear');
  });
  it('says per listing what the AI found, or why it did not read it', async () => {
    const ai = fakeAI(async () => ({ ...FACTS, bills_included: true }));
    const ls = [room('a', { title: 'Hidden bills', price: 470 }), room('b', { title: 'Too dear', price: 900 })];
    const ds = await rescore(ls, tight(), { travel: null, ai, aiCache: noCache, now: () => new Date() }, new Set());
    const [a, b] = ['fotocasa:a', 'fotocasa:b'].map((id) => ds.find((d) => d.id === id)!);
    expect(a.aiFacts).toContainEqual({ label: 'Bills', value: 'included', used: true });
    expect(a.aiNote).toBe('');
    expect(b.aiFacts).toEqual([]);
    expect(b.aiNote).toMatch(/^Not sent to the AI: 900 € a month in total, above your maximum/);
  });
  it('after a limit that will not lift, stops the AI for the whole search and says so once', async () => {
    const prompts: string[] = [];
    const ai = fakeAI(async () => { throw Object.assign(new AIError('HTTP 429: quota per day', 429), { daily: true }); }, prompts);
    const breaker = { stopped: null as AIError | null };
    const { events, emit } = collect();
    const deps = { travel: null, ai, aiCache: noCache, now: () => new Date(), sleep: async () => {} };
    const ls = [room('a', { title: 'A', price: 470 })];
    const ds = await rescore(ls, tight(), deps, new Set(), emit, { breaker });
    await rescore(ls, tight(), deps, new Set(), emit, { breaker });
    expect(prompts).toHaveLength(1);
    expect(ds[0].aiNote).toBe('The AI could not read it: HTTP 429: quota per day');
    expect(events.filter((e) => e.kind === 'warning' && /AI stopped for this search/.test(e.message))).toHaveLength(1);
  });
  it('says in the log when some AI calls failed, and why', async () => {
    const ai = fakeAI(async (n) => { if (n === 0) throw new AIError('The model did not return valid JSON'); return FACTS; });
    const { events, emit } = collect();
    const ls = Array.from({ length: 25 }, (_, i) => room(String(i), { title: `R${i}`, price: 420 }));
    await rescore(ls, tight(), { travel: null, ai, aiCache: noCache, now: () => new Date() }, new Set(), emit);
    expect(events.filter((e) => e.kind === 'warning').map((e) => e.message.trim()))
      .toContain('AI: 1 call failed (The model did not return valid JSON)');
  });
  it('only uses cached AI facts when asked not to call the AI', async () => {
    const prompts: string[] = [];
    const ai = fakeAI(async () => FACTS, prompts);
    const ds = await rescore([room('a', { title: 'A', price: 420 })], tight(), { travel: null, ai, aiCache: noCache,
      now: () => new Date() }, new Set(), undefined, { aiCacheOnly: true });
    expect(prompts).toEqual([]);
    expect(ds[0].summary).toBe('');
  });
  it('sends the best listings to the AI first, so a quota that runs out leaves the worst without it', async () => {
    const prompts: string[] = [];
    const ai = fakeAI(async () => FACTS, prompts);
    // Llegan de peor (mas caro) a mejor; la IA debe empezar por los baratos.
    const ls = Array.from({ length: 25 }, (_, i) => room(String(i), { title: `R${24 - i}`, price: 300 + (24 - i) * 6 }));
    await rescore(ls, tight(), { travel: null, ai, aiCache: noCache, now: () => new Date(), sleep: async () => {} }, new Set());
    expect(prompts[0]).toContain('Title: R0\n');
    expect(prompts[0]).not.toContain('Title: R24\n');
    expect(prompts[1]).toContain('Title: R24\n');
  });
  it('reports real times per place, and warns about a place no transport reaches', async () => {
    const far = { name: 'Family', lat: 40.42, lon: -3.68, max_minutes: null };
    const travel: TravelProvider = { name: 'transitous',
      trips: async (o, d) => o.map(() => (d.name === 'Work' ? { minutes: 12, detail: '', source: 'transitous' } : null)) };
    const { events, emit } = collect();
    const ds = await rescore(await stored(), profile({ destinations: [work, far] }), { travel, ai: null, aiCache: noCache,
      now: () => new Date() }, new Set(), emit);
    expect(ds.some((x) => x.travel.Work === 12)).toBe(true);
    const info = events.find((e) => e.message.includes('Real timetables'))!.message;
    expect(info).toMatch(/Work: \d+ of \d+/);
    expect(info).toMatch(/Family: 0 of \d+/);
    expect(events.some((e) => e.kind === 'warning' && /Family/.test(e.message) && /Settings/.test(e.message))).toBe(true);
  });
  // Transitous en Zaragoza (2026-10): solo el tranvia, asi que solo los pisos
  // cerca de el tenian horario real. Mezclar reales con estimados no es justo.
  it('uses estimates for everyone when real times reach only some listings, and says why', async () => {
    const travel: TravelProvider = { name: 'transitous',
      trips: async (o) => o.map((_, i) => (i % 10 < 3 ? { minutes: 12, detail: '', source: 'transitous' } : null)) };
    const listings = await stored();
    expect(listings.length).toBeGreaterThanOrEqual(10);
    const { events, emit } = collect();
    const ds = await rescore(listings, profile({ destinations: [work] }), { travel, ai: null, aiCache: noCache,
      now: () => new Date() }, new Set(), emit);
    expect(ds.some((x) => x.travel.Work === 12)).toBe(false);
    expect(ds.every((x) => x.travelSource !== 'transitous')).toBe(true);
    const warning = events.find((e) => e.kind === 'warning' && /only has timetables near/.test(e.message))!;
    expect(warning.message).toMatch(/Work/);
    expect(warning.message).toMatch(/estimates/);
    expect(events.find((e) => e.message.includes('Real timetables'))!.message).toMatch(/Work: \d+ of \d+, estimated/);
  });
  it('keeps real times when they reach nearly every listing', async () => {
    const travel: TravelProvider = { name: 'transitous',
      trips: async (o) => o.map((_, i) => (i % 10 < 9 ? { minutes: 12, detail: '', source: 'transitous' } : null)) };
    const { events, emit } = collect();
    const ds = await rescore(await stored(), profile({ destinations: [work] }), { travel, ai: null, aiCache: noCache,
      now: () => new Date() }, new Set(), emit);
    expect(ds.some((x) => x.travel.Work === 12)).toBe(true);
    expect(events.some((e) => /only has timetables near/.test(e.message))).toBe(false);
  });
  it('adds price context and scam signals, without AI', async () => {
    const listings = await stored();
    listings[0].description = 'Estoy en el extranjero; te envío las llaves por correo tras el pago por adelantado.';
    const ds = await rescore(listings, profile(), { travel: null, ai: null, aiCache: noCache, now: () => new Date() }, new Set());
    const d = ds.find((x) => x.id === listings[0].id)!;
    expect(d.scamSignals).toEqual(expect.arrayContaining(['Asks for payment before you visit', 'Says the owner is abroad']));
    expect(d.reasons).toContain('Check before paying: Says the owner is abroad');
    expect(ds.some((x) => x.priceContext)).toBe(true);
  });
  it('asks the AI one call at a time, and says what it spent', async () => {
    let inFlight = 0, most = 0;
    const ai = fakeAI(async () => {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return FACTS;
    });
    const { events, emit } = collect();
    const ds = await rescore(await stored(), profile({ crawl: { ai_listings: 12 } }), { travel: null, ai, aiCache: noCache,
      now: () => new Date() }, new Set(), emit);
    expect(ds.filter((x) => x.summary === 'read').length).toBeGreaterThan(4);
    expect(most).toBe(1);
    const spent = events.find((e) => typeof e.data.aiRead === 'number')!;
    expect(spent.data).toMatchObject({ aiCalls: expect.any(Number), aiTokens: expect.any(Number) });
    expect(Number(spent.data.aiCalls)).toBeGreaterThan(0);
  });
  it('waits and retries when the AI says it is getting too many requests', async () => {
    const waits: number[] = [];
    const ai = fakeAI(async (n) => { if (n === 0) throw new AIError('HTTP 429', 429); return FACTS; });

    const ds = await rescore(await stored(), profile(), { travel: null, ai, aiCache: noCache,
      now: () => new Date(), sleep: async (ms) => { waits.push(ms); } }, new Set());
    expect(waits.length).toBeGreaterThan(0);
    expect(ds.filter((x) => x.summary === 'read').length).toBeGreaterThan(3);
  });
  it('sends only the first n by score to the AI; the rest keep what it already read for free', async () => {
    const prompts: string[] = [];
    const ai = fakeAI(async () => FACTS, prompts);
    // Llegan de peor (mas caro) a mejor: R0 es el mejor.
    const ls = Array.from({ length: 12 }, (_, i) => room(String(i), { title: `R${11 - i}`, price: 380 + (11 - i) * 5 }));
    const worst = ls[0];
    const cache: AICache = { get: async (k) => (k === factsKey(ai, worst, '') ? { ...FACTS, summary: 'cached' } : undefined),
      put: async () => {} };
    const ds = await rescore(ls, tight({ ai_listings: 5 }), { travel: null, ai, aiCache: cache, now: () => new Date(),
      sleep: async () => {} }, new Set());
    expect(prompts).toHaveLength(1);
    const sent = [...prompts[0].matchAll(/Title: (R\d+)/g)].map((m) => m[1]);
    expect(sent).toEqual(['R0', 'R1', 'R2', 'R3', 'R4']);
    const byTitle = (t: string) => ds.find((d) => ls.find((l) => l.id === d.id)!.title === t)!;
    expect(byTitle('R11').summary).toBe('cached');
    expect(byTitle('R8').summary).toBe('');
    expect(byTitle('R8').aiNote).toBe('Not sent to the AI: only the best 5 of each search are');
  });
});

describe('wishes from the AI', () => {
  it('count only with a description of your own, and never for price, bills or who lives there', () => {
    expect(ownWishes(['pets allowed', 'Only for women'], '')).toEqual([]);
    expect(ownWishes(['pets allowed', 'Only for women', 'Under 450 euros budget', 'bills included', 'has a balcony'],
      'Tengo un gato y quiero balcón')).toEqual(['pets allowed', 'has a balcony']);
  });
});
