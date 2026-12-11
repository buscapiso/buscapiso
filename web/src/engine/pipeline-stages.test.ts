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

describe('runSearch: reports, AI and stages', () => {
  it('reports the crawl as it goes: the plan, each page with a few listings, and each portal finishing', async () => {
    const { d } = deps();
    const { events, emit } = collect();
    await runSearch(profile({ crawl: { max_pages: 2, details_to_read: 0 } }), d, emit);
    const plan = events.find((e) => e.data.plan)!.data.plan as Record<string, number>;
    expect(Object.keys(plan).sort()).toEqual(['depisoenpiso', 'fotocasa', 'idealista', 'roomgo']);
    expect(plan.roomgo).toBe(2);    // una sola URL, dos paginas como mucho
    const pages = events.filter((e) => e.data.page);
    expect(pages.length).toBeGreaterThan(3);
    const first = pages.find((e) => e.data.source === 'idealista')!;
    expect(first.data.found).toBe(first.data.count);
    const sample = first.data.sample as { title: string; price: number; url: string; source: string }[];
    expect(sample.length).toBeGreaterThan(0);
    expect(sample.length).toBeLessThanOrEqual(3);
    expect(sample[0]).toMatchObject({ source: 'idealista', url: expect.stringContaining('idealista.com') });
    const finished = events.filter((e) => e.data.finished).map((e) => e.data.source).sort();
    expect(finished).toEqual(['depisoenpiso', 'fotocasa', 'idealista', 'roomgo']);
  }, 30_000);

  it('fills the list while placing listings, with cached AI facts and no AI calls', async () => {
    let t = Date.parse('2026-10-09T10:00:00Z');
    const geoStore = new Map();
    // Cada consulta al geocodificador avanza el reloj 6 s: toca vista previa.
    const geocoder = new Geocoder({ get: async (q) => geoStore.get(q), put: async (q, v) => { geoStore.set(q, v); } },
      async () => { t += 6000; return [{ lat: '41.39', lon: '2.16' }]; }, async () => {}, () => 0);
    let aiCalls = 0;
    const cached = listingFacts.parse({ household_gender: 'mixed', summary: 'from before' });
    const ai: AIProvider = { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 }, text: async () => '',
      json: (async () => { aiCalls++; throw new AIError('no'); }) as AIProvider['json'] };
    const { d, mem } = deps({ geocoder, ai, aiCache: { get: async () => cached, put: async () => {} }, now: () => new Date(t) });
    let stage = 0;
    const previews: { summaries: number; calls: number }[] = [];
    await runSearch(profile({ sources: ['idealista'], crawl: { max_pages: 1, details_to_read: 0 } }), d, (kind, _m, data = {}) => {
      if (kind === 'stage') stage = Number(data.step);
      if (data.results && stage === 2) {
        previews.push({ summaries: [...mem.derived.values()].filter((x) => x.summary === 'from before').length, calls: aiCalls });
      }
    });
    expect(previews.length).toBeGreaterThanOrEqual(2);
    expect(previews.every((x) => x.summaries > 0 && x.calls === 0)).toBe(true);
  }, 30_000);

  it('calls the AI once in the whole search when its daily quota is gone', async () => {
    let calls = 0;
    const ai: AIProvider = { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 }, text: async () => '',
      json: (async () => { calls++; throw Object.assign(new AIError('HTTP 429: per day', 429), { daily: true }); }) as AIProvider['json'] };
    const { d } = deps({ ai });
    const { events, emit } = collect();
    // Con fichas que leer: hay una segunda puntuacion despues de leerlas.
    await runSearch(profile({ sources: ['idealista'], crawl: { max_pages: 1, details_to_read: 3 } }), d, emit);
    expect(events.some((e) => e.message.includes('full listings read'))).toBe(true);
    expect(calls).toBe(1);
  }, 30_000);

  it('puts first results in the list before the search ends', async () => {
    const { d, mem } = deps();
    const seen: number[] = [];
    await runSearch(profile(), d, (kind, message, data = {}) => {
      if (data.results) seen.push(mem.derived.size);
      if (kind === 'stage' && data.step === 4) seen.push(-1);
    });
    // Al menos una entrega antes de leer las fichas, y con anuncios dentro.
    expect(seen.indexOf(-1)).toBeGreaterThan(0);
    expect(seen[0]).toBeGreaterThan(0);
  }, 30_000);

  it('warns when one of your places is far from the city you search in', async () => {
    const { d } = deps();
    const { events, emit } = collect();
    await runSearch(profile({ sources: ['fotocasa'], destinations: [{ name: 'Familia', lat: 40.42, lon: -3.68, max_minutes: null }] }),
      d, emit);
    expect(events.some((e) => e.kind === 'warning' && /Familia.*km from Barcelona/.test(e.message))).toBe(true);
  });
  it('says how long each stage took', async () => {
    let t = Date.parse('2026-10-09T10:00:00Z');
    const { d } = deps({ now: () => new Date((t += 61_000)) });
    const { events, emit } = collect();
    await runSearch(profile({ sources: ['fotocasa'] }), d, emit);
    expect(events.filter((e) => /took \d+ min/.test(e.message)).length).toBeGreaterThanOrEqual(5);
    expect(events.every((e) => typeof e.data.elapsed === 'number')).toBe(true);
  }, 30_000);

  it('reads the full listing of the best Idealista rooms once', async () => {
    const calls: string[] = [];
    const { d, mem } = deps({ fetchPage: extension({ calls }) });
    await runSearch(profile({ sources: ['idealista'] }), d, collect().emit);
    const read = [...mem.listings.values()].filter((l) => l.detailRead);
    expect(read.length).toBeGreaterThan(0);
    expect(read.length).toBeLessThanOrEqual(3);
    const before = calls.length;
    await runSearch(profile({ sources: ['idealista'] }), d, collect().emit);
    // Ya leidas: la segunda busqueda no vuelve a pedir esas fichas.
    expect(calls.slice(before).filter((u) => read.some((l) => l.url === u))).toEqual([]);
  }, 30_000);
});
