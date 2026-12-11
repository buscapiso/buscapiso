import { render, screen, waitFor, within } from '@testing-library/svelte';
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
  expect(await screen.findByRole('button', { name: 'Up to €650' })).toBeInTheDocument();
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
  // Un solo recibimiento: el asistente. Aqui solo se apunta a el, y no se ofrece buscar.
  expect(await screen.findByRole('link', { name: 'Set up step by step' })).toHaveAttribute('href', '#/welcome');
  expect(screen.queryByRole('heading', { name: 'Welcome to buscapiso' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Search now' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Add a place' })).toBeInTheDocument();
});

test('while the listings load it says so instead of a bare ellipsis', async () => {
  render(Rooms, { filter: 'new', view: 'list' });
  const loading = screen.getByRole('status', { name: '' });
  expect(loading).toHaveTextContent('Loading your listings…');
  expect(loading).toHaveAttribute('aria-busy', 'true');
  await screen.findByText('Room a');
});

test('the map view explains its dots, not numbered pins; the list view keeps the numbered legend', async () => {
  const { unmount } = render(Rooms, { filter: 'new', view: 'map' });
  expect(await screen.findByText(/Coloured dots are your best matches/)).toBeInTheDocument();
  expect(screen.queryByText(/carry the number/)).toBeNull();
  unmount();
  render(Rooms, { filter: 'new', view: 'list' });
  expect(await screen.findByText(/Pins carry the number of their ad/)).toBeInTheDocument();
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
  expect(screen.getByRole('button', { name: 'Up to €1,400' })).toBeInTheDocument();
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

test('the list can be sorted by price or by the time to one of your places, and remembers it', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('/api/listings')) return new Response(JSON.stringify([
      { ...L('a', 'new'), score: 90, total_cost: 600, travel: { Uni: 30 } },
      { ...L('b', 'new'), score: 70, total_cost: 450, travel: { Uni: 10 } },
      { ...L('c', 'new'), score: 80, total_cost: 500, travel: { Uni: 20 } }]));
    if (u.includes('/api/profiles/active')) return new Response(JSON.stringify({ ...profile,
      destinations: [{ name: 'Uni', lat: 41.38, lon: 2.11, max_minutes: 60 }] }));
    if (u.includes('/api/contact')) return new Response(JSON.stringify({ items: [] }));
    return new Response(JSON.stringify({ running: false, id: null, events: [], summary: null }));
  });
  const order = () => screen.getAllByRole('article').map((a) => a.textContent!.match(/Room [abc]/)?.[0]).filter(Boolean);
  const { unmount } = render(Rooms, { filter: 'new', view: 'list' });
  await screen.findByText('Room a');
  expect(order()).toEqual(['Room a', 'Room c', 'Room b']);
  const menu = screen.getByLabelText('Sort by');
  expect([...(menu as HTMLSelectElement).options].map((o) => o.text))
    .toEqual(['Best match', 'Lowest monthly total', 'Nearest to Uni', 'Newest found']);
  await userEvent.selectOptions(menu, 'Lowest monthly total');
  expect(order()).toEqual(['Room b', 'Room c', 'Room a']);
  await userEvent.selectOptions(menu, 'Nearest to Uni');
  expect(order()).toEqual(['Room b', 'Room c', 'Room a']);
  unmount();
  render(Rooms, { filter: 'new', view: 'list' });
  await screen.findByText('Room a');
  expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('travel:Uni');
  localStorage.clear();
});

test('resting the pointer on a card shows a preview beside it, without leaving the list', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.mocked(fetch).mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('/api/listings')) return new Response(JSON.stringify([{ ...L('a', 'new'), description: 'Piso luminoso con balcón.',
      pros: ['Balcony'], cons: ['Interior'], red_flags: [], scam_signals: [], url: 'https://www.idealista.com/inmueble/1/',
      ai_facts: [{ label: 'Bathroom', value: 'private', used: true }], reasons: ['bills included (+8)'] }]));
    if (u.includes('/api/profiles/active')) return new Response(JSON.stringify(profile));
    if (u.includes('/api/contact')) return new Response(JSON.stringify({ items: [] }));
    return new Response(JSON.stringify({ running: false, id: null, events: [], summary: null }));
  });
  render(Rooms, { filter: 'new', view: 'list' });
  const card = (await screen.findByText('Room a')).closest('article')!;
  await userEvent.hover(card);
  const preview = await screen.findByRole('dialog', { name: 'Preview: Room a' });
  expect(preview).toHaveTextContent('Piso luminoso con balcón.');
  expect(preview).toHaveTextContent('Balcony');
  expect(preview).toHaveTextContent('Bathroom private');
  expect(preview).toHaveTextContent('bills included (+8)');
  expect(within(preview).getByRole('link', { name: 'Open the full listing' })).toHaveAttribute('href', '#/listing/a');
  await userEvent.unhover(card);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('on a touch screen there is no preview', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  render(Rooms, { filter: 'new', view: 'list' });
  await userEvent.hover((await screen.findByText('Room a')).closest('article')!);
  await new Promise((r) => setTimeout(r, 600));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a long list shows the first fifty, on the list and on the map, and more on request', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('/api/listings')) return new Response(JSON.stringify(
      Array.from({ length: 120 }, (_, i) => ({ ...L(`r${i}`, 'new'), score: 200 - i }))));
    if (u.includes('/api/profiles/active')) return new Response(JSON.stringify(profile));
    if (u.includes('/api/contact')) return new Response(JSON.stringify({ items: [] }));
    return new Response(JSON.stringify({ running: false, id: null, events: [], summary: null }));
  });
  render(Rooms, { filter: 'new', view: 'list' });
  await screen.findByText('Room r0');
  const cards = () => screen.getAllByRole('article').filter((a) => /Room r\d+/.test(a.textContent ?? '')).length;
  expect(cards()).toBe(50);
  expect(screen.getByText('Showing 50 of 120')).toBeInTheDocument();
  expect(screen.queryByText('Room r50')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show 50 more' }));
  expect(cards()).toBe(100);
  await userEvent.click(screen.getByRole('button', { name: 'Show 20 more' }));
  expect(cards()).toBe(120);
  expect(screen.queryByRole('button', { name: /^Show \d+ more/ })).toBeNull();
}, 20_000);  // 120 tarjetas en jsdom tardan, sobre todo con el resto de la suite a la vez.

describe('keyboard triage', () => {
  const posted = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
    .filter(([, init]) => init?.method === 'POST').map(([u, init]) => [String(u), JSON.parse(String(init.body ?? '{}'))]);

  test('j and k move between cards, and l likes the one in focus', async () => {
    render(Rooms, { filter: 'new', view: 'list' });
    await screen.findByText('Room a');
    await userEvent.keyboard('j');
    expect(document.getElementById('card-a')).toHaveClass('boxed');
    await userEvent.keyboard('j');
    expect(document.getElementById('card-b')).toHaveClass('boxed');
    await userEvent.keyboard('k');
    expect(document.getElementById('card-a')).toHaveClass('boxed');
    await userEvent.keyboard('l');
    await waitFor(() => expect(posted()).toContainEqual(['/api/listings/a/status', { status: 'liked' }]));
    // La tarjeta sale de "New" y el foco pasa a la siguiente.
    await waitFor(() => expect(screen.queryByText('Room a')).toBeNull());
    expect(document.getElementById('card-b')).toHaveClass('boxed');
  });

  test('h hides, c adds to the contact list, o opens the listing', async () => {
    render(Rooms, { filter: 'new', view: 'list' });
    await screen.findByText('Room a');
    await userEvent.keyboard('jc');
    await waitFor(() => expect(posted()).toContainEqual(['/api/contact/add', { ids: ['a'] }]));
    await userEvent.keyboard('o');
    expect(location.hash).toBe('#/listing/a');
    await userEvent.keyboard('h');
    await waitFor(() => expect(posted()).toContainEqual(['/api/listings/a/status', { status: 'hidden' }]));
  });

  test('keys are ignored while typing in a field or with a modifier', async () => {
    render(Rooms, { filter: 'new', view: 'list' });
    await screen.findByText('Room a');
    await userEvent.keyboard('j');
    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.keyboard('l');
    await userEvent.keyboard('{Control>}l{/Control}');
    expect(posted().filter(([u]) => String(u).includes('/status'))).toEqual([]);
  });

  test('the ? hint shows the shortcuts', async () => {
    render(Rooms, { filter: 'new', view: 'list' });
    await screen.findByText('Room a');
    await userEvent.keyboard('?');
    const help = screen.getByRole('region', { name: 'Keyboard shortcuts' });
    expect(within(help).getByText('add to the contact list')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Keyboard shortcuts' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Shortcuts/ }));
    expect(screen.getByRole('region', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
  });
});
