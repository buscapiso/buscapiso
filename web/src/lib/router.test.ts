import { href, parse } from './router.svelte';

test.each([
  ['', { name: 'rooms', filter: 'new', view: 'list' }],
  ['#/', { name: 'rooms', filter: 'new', view: 'list' }],
  ['#/?f=liked&v=map', { name: 'rooms', filter: 'liked', view: 'map' }],
  ['#/?f=nonsense&v=nope', { name: 'rooms', filter: 'new', view: 'list' }],
  ['#/listing/abc123', { name: 'listing', id: 'abc123' }],
  ['#/settings', { name: 'settings', section: 'search' }],
  ['#/settings/ai', { name: 'settings', section: 'ai' }],
  ['#/extension', { name: 'extension' }],
  ['#/welcome', { name: 'welcome' }],
  ['#/contact', { name: 'contact' }],
  // Rutas antiguas: marcadores y enlaces que ya existan siguen funcionando.
  ['#/liked', { name: 'rooms', filter: 'liked', view: 'list' }],
  // "Ask first" ya no es una lista: el enlace viejo lleva a New.
  ['#/ask', { name: 'rooms', filter: 'new', view: 'list' }],
  ['#/map', { name: 'rooms', filter: 'new', view: 'map' }],
  ['#/board', { name: 'rooms', filter: 'new', view: 'board' }],
  ['#/search', { name: 'rooms', filter: 'new', view: 'list' }],
  ['#/phone', { name: 'settings', section: 'alerts' }],
  ['#/settings/phone', { name: 'settings', section: 'alerts' }],
  ['#/profile', { name: 'settings', section: 'search' }],
])('parses %s', (hash, route) => {
  expect(parse(hash)).toEqual(route);
});

test('href and parse agree', () => {
  for (const r of [
    { name: 'rooms', filter: 'progress', view: 'board' },
    { name: 'listing', id: 'x1' },
    { name: 'settings', section: 'places' },
    { name: 'extension' },
    { name: 'welcome' },
    { name: 'contact' },
  ] as const) {
    expect(parse(href(r))).toEqual(r);
  }
});

test('the default rooms route has a short address', () => {
  expect(href({ name: 'rooms', filter: 'new', view: 'list' })).toBe('#/');
});

test('a malformed listing hash falls back to the default route instead of throwing', () => {
  expect(parse('#/listing/%E0%A4%A')).toEqual({ name: 'rooms', filter: 'new', view: 'list' });
});
