import { sortListings, storedSort, storeSort } from './sortListings';
import type { Listing } from './api';

const L = (id: string, o: Partial<Listing>) => ({ id, score: 50, total_cost: 500, travel: {}, first_seen: '2026-12-01T00:00:00Z',
  surface_m2: null, ...o }) as Listing;
const ids = (ls: Listing[]) => ls.map((l) => l.id);

test('sorts by score, total cost, time to a place, newest or size; unknowns go last, ties by score', () => {
  const ls = [
    L('a', { score: 90, total_cost: 520, travel: { Uni: 30 }, first_seen: '2026-12-01T00:00:00Z', surface_m2: 60 }),
    L('b', { score: 70, total_cost: 400, travel: { Uni: 10 }, first_seen: '2026-12-10T00:00:00Z', surface_m2: 80 }),
    L('c', { score: 80, total_cost: null, travel: {}, first_seen: 'nope' }),
    L('d', { score: 85, total_cost: 400, travel: { Uni: 20 }, first_seen: '2026-12-05T00:00:00Z', surface_m2: 70 }),
  ];
  expect(ids(sortListings(ls, 'score'))).toEqual(['a', 'd', 'c', 'b']);
  expect(ids(sortListings(ls, 'price'))).toEqual(['d', 'b', 'a', 'c']);
  expect(ids(sortListings(ls, 'travel:Uni'))).toEqual(['b', 'd', 'a', 'c']);
  expect(ids(sortListings(ls, 'newest'))).toEqual(['b', 'd', 'a', 'c']);
  expect(ids(sortListings(ls, 'size'))).toEqual(['b', 'd', 'a', 'c']);
  expect(ids(ls)).toEqual(['a', 'b', 'c', 'd']);
});

test('remembers the order, and forgets one that no longer applies', () => {
  storeSort('travel:Uni');
  expect(storedSort(['score', 'price', 'travel:Uni'])).toBe('travel:Uni');
  expect(storedSort(['score', 'price'])).toBe('score');
  localStorage.clear();
});
