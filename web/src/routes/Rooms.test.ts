import { render, screen, within } from '@testing-library/svelte';
import Rooms from './Rooms.svelte';
import userEvent from '@testing-library/user-event';

const L = (id: string, status: string, group = 'accepted', type = 'room') => ({
  id, status, group, type, title: `${type === 'flat' ? 'Flat' : 'Room'} ${id}`, total_cost: 500, price: 450, expenses: 50, score: 90,
  travel: {}, routes: {}, neighbourhood: 'Sants', municipality: 'Barcelona', photo: '', portal: 'idealista',
  lat: 41.37, lon: 2.14, summary: '', reasons: [],
});

const FLAT = { ideal_rent: 1100, max_rent: 1400, assumed_bills: 120, min_bedrooms: 2,
  min_surface_m2: 60, elevator_required: false, furnished: 'any' };
const profile = { name: 'default', listing_type: 'room', sources: ['idealista'],
  flat_sources: ['fotocasa', 'habitaclia'], flat: FLAT, destinations: [],
  budget: { ideal_total: 500, max_total: 650, assumed_expenses: 55 },
  household: { gender: 'female_only' }, zones: { exclude: [], penalize: [], prefer: [] }, crawl: {}, weights: {} };

beforeEach(() => {
  vi.stubGlobal('EventSource', class { close() {} });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('/api/listings')) return new Response(JSON.stringify([
      L('a', 'new'), L('b', 'new'), L('c', 'liked'), L('d', 'contacted'), L('e', 'new', 'possible'), L('f', 'hidden')]));
    if (u.includes('/api/profiles/active')) return new Response(JSON.stringify(profile));
    return new Response(JSON.stringify({ running: false, id: null, events: [], summary: null }));
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('filters are chips with counts; listings to ask about stay in New', async () => {
  render(Rooms, { filter: 'new', view: 'list' });
  await screen.findByText('Room a');
  const filtros = screen.getByRole('navigation', { name: 'Filter by status' });
  const n = (label: string) => within(filtros).getByRole('link', { name: new RegExp(`^${label}`) }).textContent;
  expect(n('New')).toMatch(/3/);
  expect(n('Liked')).toMatch(/1/);
  expect(n('In progress')).toMatch(/1/);
  expect(within(filtros).queryByRole('link', { name: /^Ask first/ })).toBeNull();
  expect(n('Hidden')).toMatch(/1/);
  expect(screen.getByText('Room a')).toBeInTheDocument();
  expect(screen.queryByText('Room c')).toBeNull();
});

test('each filter link keeps the current view', async () => {
  render(Rooms, { filter: 'new', view: 'map' });
  const filtros = await screen.findByRole('navigation', { name: 'Filter by status' });
  expect(within(filtros).getByRole('link', { name: /^Liked/ })).toHaveAttribute('href', '#/?f=liked&v=map');
});

test('the board view shows tracking columns instead of status chips', async () => {
  render(Rooms, { filter: 'new', view: 'board' });
  expect(await screen.findByRole('region', { name: 'Liked' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'Filter by status' })).toBeNull();
});

test('search and criteria live on the same page', async () => {
  render(Rooms, { filter: 'new', view: 'list' });
  expect(await screen.findByRole('button', { name: 'Search now' })).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Up to 650 €' })).toBeInTheDocument();
});

test('the first time, it shows where to start', async () => {
  vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('/api/listings')) return new Response(JSON.stringify([]));
    if (u.includes('/api/profiles/active')) return new Response(JSON.stringify({ ...profile, destinations: [] }));
    if (u.includes('/api/browser')) return new Response(JSON.stringify({ installed: true, installing: false, log: [], error: null }));
    return new Response(JSON.stringify({ running: false, id: null, events: [], summary: null }));
  });
  render(Rooms, { filter: 'new', view: 'list' });
  expect(await screen.findByRole('heading', { name: 'Welcome to buscapiso' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Add the places you go often' })).toHaveAttribute('href', '#/settings/places');
  expect(screen.getByRole('link', { name: 'Set your budget and household' })).toHaveAttribute('href', '#/settings');
});

test('a flat search shows only whole flats, and says how many rooms are hidden', async () => {
  vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('/api/listings')) return new Response(JSON.stringify([
      L('a', 'new'), L('b', 'new'), L('x', 'new', 'accepted', 'flat')]));
    if (u.includes('/api/profiles/active')) return new Response(JSON.stringify({ ...profile, listing_type: 'flat' }));
    return new Response(JSON.stringify({ running: false, id: null, events: [], summary: null }));
  });
  render(Rooms, { filter: 'new', view: 'list' });
  expect(await screen.findByText('Flat x')).toBeInTheDocument();
  expect(screen.queryByText('Room a')).toBeNull();
  expect(screen.getByText(/2 saved rooms are hidden because you're looking for whole flats/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Whole flats' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Up to 1400 €' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '2+ bedrooms · 60+ m²' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Women only' })).toBeNull();
});

test('the list has its map beside it, and each card can be found from its pin', async () => {
  render(Rooms, { filter: 'new', view: 'list' });
  expect(await screen.findByText('Room a')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Map of your listings' })).toBeInTheDocument();
  expect(document.getElementById('card-a')).not.toBeNull();
});

test('Liked can send all its listings to the contact list', async () => {
  render(Rooms, { filter: 'liked', view: 'list' });
  await userEvent.click(await screen.findByRole('button', { name: 'Contact these 1' }));
  const add = vi.mocked(fetch).mock.calls.find(([u]) => String(u) === '/api/contact/add');
  expect(JSON.parse(String(add?.[1]?.body))).toEqual({ ids: ['c'] });
  expect(location.hash).toBe('#/contact');
  location.hash = '';
});

test('New has no bulk contact button', async () => {
  render(Rooms, { filter: 'new', view: 'list' });
  await screen.findByText('Room a');
  expect(screen.queryByRole('button', { name: /^Contact these/ })).toBeNull();
});

test('every card can go to the contact list and back without opening it', async () => {
  render(Rooms, { filter: 'liked', view: 'list' });
  const card = (await screen.findByText('Room c')).closest('article')!;
  const button = within(card).getByRole('button', { name: 'Contact' });
  expect(button).toHaveAttribute('aria-pressed', 'false');
  vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ items: [{ id: 'c' }] })));
  await userEvent.click(button);
  const add = vi.mocked(fetch).mock.calls.find(([u]) => String(u) === '/api/contact/add');
  expect(JSON.parse(String(add?.[1]?.body))).toEqual({ ids: ['c'] });
  const on = within(card).getByRole('button', { name: 'In contact list ✓' });
  expect(on).toHaveAttribute('aria-pressed', 'true');
  vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ items: [] })));
  await userEvent.click(on);
  expect(vi.mocked(fetch).mock.calls.some(([u, i]) => String(u) === '/api/contact/items/c' && i?.method === 'DELETE')).toBe(true);
  expect(within(card).getByRole('button', { name: 'Contact' })).toHaveAttribute('aria-pressed', 'false');
});
