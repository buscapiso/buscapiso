import { costLine, directionsUrl, fmtDate, fmtEur, lineChips, lineColor, scoreColor, legParts } from './format';
import type { Listing } from './api';

let lang = 'en';
vi.mock('./i18n', async (orig) => ({ ...(await orig<typeof import('./i18n')>()), locale: () => lang }));
afterEach(() => { lang = 'en'; });

const base = { price: 450, expenses: 50 } as Listing;

test.each([
  [{ ...base }, '€450 + €50 bills'],
  [{ ...base, expenses: 0 }, 'bills included'],
  [{ ...base, expenses: null }, 'bills not stated'],
])('cost line %#', (l, text) => {
  expect(costLine(l)).toBe(text);
});


test('route chips are the lines of a route, in order', () => {
  expect(lineChips('4 min a Sants Estació + L5 > L9S (1 transbordo) = 22 min')).toEqual(['L5', 'L9S']);
  expect(lineChips('3 min andando')).toEqual([]);
  expect(lineChips(undefined)).toEqual([]);
});

test('known lines carry their network colour', () => {
  expect(lineColor('L5')).toBe('#0078bd');
  expect(lineColor('L9S')).toBe('#f68b1f');
  expect(lineColor('R2')).toBeNull();
});

test('the best third of listings is highlighted on the map', () => {
  expect(scoreColor(95, 100)).toBe('var(--accent)');
  expect(scoreColor(50, 100)).toBe('var(--muted)');
});

test('directions open Google Maps with the right travel mode', () => {
  const u = new URL(directionsUrl({ lat: 41.3792, lon: 2.1404 }, { lat: 41.3519, lon: 2.1307 }, 'bike'));
  expect(u.origin + u.pathname).toBe('https://www.google.com/maps/dir/');
  expect(u.searchParams.get('api')).toBe('1');
  expect(u.searchParams.get('origin')).toBe('41.3792,2.1404');
  expect(u.searchParams.get('destination')).toBe('41.3519,2.1307');
  expect(u.searchParams.get('travelmode')).toBe('bicycling');
});

test('turns a route into short parts to show under the map', () => {
  const route = { minutes: 19, legs: [
    { mode: 'walk' as const, line: '', color: null, from: '', to: 'Sants Estació', minutes: 4, points: [] },
    { mode: 'transit' as const, line: 'L1', color: '#CE1126', from: 'Sants Estació', to: 'Espanya', minutes: 5, points: [] },
    { mode: 'transit' as const, line: 'L3', color: null, from: 'Espanya', to: 'Drassanes', minutes: 6, points: [] },
    { mode: 'transit' as const, line: '79', color: null, from: 'Drassanes', to: 'Fira', minutes: 7, points: [] },
    { mode: 'walk' as const, line: '', color: null, from: 'Fira', to: '', minutes: 0, points: [] },
  ] };
  expect(legParts(route)).toEqual([
    { kind: 'walk', text: 'walk 4 min', color: null },
    { kind: 'ride', line: 'L1', text: 'Sants Estació → Espanya, 5 min', color: '#CE1126' },
    // Sin color del servidor: el de la linea de metro conocida.
    { kind: 'ride', line: 'L3', text: 'Espanya → Drassanes, 6 min', color: lineColor('L3') },
    { kind: 'ride', line: '79', text: 'Drassanes → Fira, 7 min', color: null },
  ]);
});

test('euros are whole, with a thousands separator, in the interface language', () => {
  expect(fmtEur(1250)).toBe('€1,250');
  expect(fmtEur(470)).toBe('€470');
  expect(fmtEur(null)).toBe('?');
  lang = 'es';
  expect(fmtEur(12500)).toMatch(/^12\.500\s€$/);
  lang = 'ca';
  expect(fmtEur(470)).toMatch(/^470\s€$/);
});

test('dates follow the interface language, not the browser', () => {
  expect(fmtDate('2026-12-11T10:00:00Z')).toBe('11/12/2026');
  lang = 'en';
  expect(fmtDate(null)).toBe('?');
});
