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

describe('runSearch: placing', () => {
  it('places every listing by its neighbourhood and looks up only the best addresses', async () => {
    const queries: string[] = [];
    const geoStore = new Map();
    const geocoder = new Geocoder({ get: async (q) => geoStore.get(q), put: async (q, v) => { geoStore.set(q, v); } },
      // Como Nominatim con addressdetails: municipio y portal.
      async (url) => { queries.push(new URL(url).searchParams.get('q')!);
        return [{ lat: '41.39', lon: '2.16', address: { city: 'Barcelona', house_number: '1' } }]; },
      async () => {}, () => 0);
    const { d, mem } = deps({ geocoder });
    await runSearch(profile({ sources: ['idealista'], crawl: { max_pages: 1, details_to_read: 0, real_travel_times: 2 } }), d, collect().emit);
    const ls = [...mem.listings.values()];
    expect(ls.length).toBeGreaterThan(2);
    expect(ls.every((l) => l.lat !== null)).toBe(true);
    const addressQueries = queries.filter((q) => ls.some((l) => l.address && l.address !== l.neighbourhood && q.startsWith(`${streetName(l.address)},`)));
    expect(addressQueries).toHaveLength(2);
    expect(ls.filter((l) => !l.approximateLocation)).toHaveLength(2);
  }, 30_000);

  it('asks once per neighbourhood, even when the lookup keeps failing', async () => {
    const queries: string[] = [];
    const geocoder = new Geocoder({ get: async () => undefined, put: async () => {} },
      async (url) => { queries.push(new URL(url).searchParams.get('q')!); throw new Error('offline'); }, async () => {}, () => 0);
    const { d, mem } = deps({ geocoder });
    await runSearch(profile({ sources: ['idealista'], crawl: { max_pages: 1, details_to_read: 0, real_travel_times: 0 } }), d, collect().emit);
    const ls = [...mem.listings.values()];
    const places = new Set(ls.map((l) => `${l.neighbourhood}|${l.municipality}`));
    expect(ls.length).toBeGreaterThan(places.size);
    // Cada barrio, su barrio y su municipio como mucho: no una vez por anuncio.
    expect(queries.filter((q) => q.endsWith(', España')).length).toBeLessThanOrEqual(places.size * 2);
  }, 30_000);

  it('keeps the exact address after reading full listings', async () => {
    const geocoder = new Geocoder({ get: async () => undefined, put: async () => {} },
      async () => [{ lat: '41.39', lon: '2.16', address: { city: 'Barcelona', house_number: '1' } }], async () => {}, () => 0);
    const { d, mem } = deps({ geocoder });
    await runSearch(profile({ sources: ['idealista'], crawl: { max_pages: 1, details_to_read: 3, real_travel_times: 3 } }), d, collect().emit);
    const ls = [...mem.listings.values()];
    expect(ls.filter((l) => l.detailRead).length).toBeGreaterThan(0);
    expect(ls.filter((l) => l.detailRead).every((l) => !l.approximateLocation)).toBe(true);
  }, 30_000);

  it('leaves alone the position a portal gives, even a vague one', async () => {
    const queries: string[] = [];
    // Un sitio que ningun portal daria: si aparece, lo puso el geocodificador.
    const geocoder = new Geocoder({ get: async () => undefined, put: async () => {} },
      async (url) => { queries.push(new URL(url).searchParams.get('q')!); return [{ lat: '1', lon: '1' }]; },
      async () => {}, () => 0);
    const { d, mem } = deps({ geocoder });
    await runSearch(profile({ sources: ['fotocasa'], crawl: { max_pages: 1, details_to_read: 0 } }), d, collect().emit);
    const ls = [...mem.listings.values()];
    expect(queries).toEqual([]);
    expect(ls.filter((l) => l.lat === 1)).toEqual([]);
    // Fotocasa da coordenadas, aproximadas a proposito en muchos anuncios.
    expect(ls.some((l) => l.approximateLocation && l.address)).toBe(true);
  }, 30_000);

});
