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

describe('runSearch: crawling and stopping', () => {
  it('crawls every portal, stores raw listings, scores them and reports', async () => {
    const { d, mem } = deps();
    const { events, emit } = collect();
    const s = await runSearch(profile(), d, emit);
    const sources = new Set([...mem.listings.values()].map((l) => l.source));
    expect(sources).toEqual(new Set(['idealista', 'fotocasa', 'roomgo', 'depisoenpiso']));
    expect(s.crawled).toBe(mem.listings.size);
    expect(s.accepted).toBeGreaterThan(0);
    expect(s.new).toBeGreaterThan(0);
    expect(mem.derived.size).toBe(mem.listings.size);
    expect(events.at(-1)).toMatchObject({ kind: 'done', data: { accepted: s.accepted } });
    // Lo guardado es lo del portal: sin puntuacion ni trayectos.
    const any = [...mem.listings.values()][0] as unknown as Record<string, unknown>;
    expect(any.score).toBeUndefined();
    expect(any.firstSeen).toBe('2026-10-09T10:00:00.000Z');
    // Las fichas de De Piso en Piso se leen todas (por POST, sin extension).
    expect([...mem.listings.values()].filter((l) => l.source === 'depisoenpiso').every((l) => l.detailRead)).toBe(true);
  }, 30_000);

  it('keeps going when a captcha nobody solves times out on one portal', async () => {
    const { d, mem } = deps({ fetchPage: extension({ block: 'idealista' }) });
    const { events, emit } = collect();
    await runSearch(profile(), d, emit);
    expect(events.some((e) => e.kind === 'captcha' && e.data.portal === 'idealista')).toBe(true);
    expect(events.some((e) => e.kind === 'warning' && e.message.includes('idealista is blocking'))).toBe(true);
    expect([...mem.listings.values()].some((l) => l.source === 'fotocasa')).toBe(true);
    expect(events.at(-1)!.kind).toBe('done');
  }, 30_000);

  it('stops Idealista at once when it bans the connection, and says why', async () => {
    const BAN = '<html><body><h1>Se ha detectado un uso indebido</h1><p>El acceso se ha bloqueado</p>' + ' '.repeat(9000) + '</body></html>';
    const calls: string[] = [];
    const base = extension();
    const fetchPage: FetchPage = async (req, n) => {
      if (req.portal === 'idealista') { calls.push(req.url); return { ok: true, html: BAN, finalUrl: req.url, via: 'tab' }; }
      return base(req, n);
    };
    const { d, mem } = deps({ fetchPage });
    const { events, emit } = collect();
    await runSearch(profile(), d, emit);
    expect(calls).toHaveLength(1);
    expect(events.some((e) => e.kind === 'warning' && /idealista has blocked this connection/i.test(e.message))).toBe(true);
    expect([...mem.listings.values()].some((l) => l.source === 'fotocasa')).toBe(true);
  }, 30_000);

  it('without the extension, only portals that allow it are read', async () => {
    const { d, mem } = deps({ fetchPage: null });
    const { events, emit } = collect();
    await runSearch(profile(), d, emit);
    expect(new Set([...mem.listings.values()].map((l) => l.source))).toEqual(new Set(['depisoenpiso']));
    expect(events.filter((e) => e.message.includes('needs the buscapiso extension'))).toHaveLength(3);
  }, 30_000);

  it('stops when cancelled', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const { d } = deps({ signal: ctl.signal });
    const { events, emit } = collect();
    await runSearch(profile(), d, emit);
    expect(events.at(-1)).toMatchObject({ kind: 'error', data: { cancelled: true } });
  });

  it('keeps the crawled listings when stopped while placing them on the map', async () => {
    const ctl = new AbortController();
    const geocoder = new Geocoder({ get: async () => undefined, put: async () => {} },
      async () => { ctl.abort(); return []; }, async () => {}, () => 0);
    const { d, mem } = deps({ geocoder, signal: ctl.signal });
    const { events, emit } = collect();
    await runSearch(profile({ sources: ['idealista'] }), d, emit);
    expect(events.at(-1)).toMatchObject({ kind: 'error', data: { cancelled: true } });
    expect([...mem.listings.values()].filter((l) => l.source === 'idealista').length).toBeGreaterThan(0);
  }, 30_000);

});
