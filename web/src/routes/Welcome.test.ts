import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import Welcome from './Welcome.svelte';
import { ext } from '../lib/extensionState.svelte';

vi.mock('../lib/extension', async (orig) => ({ ...(await orig<typeof import('../lib/extension')>()),
  detectExtension: async () => ext.status }));

// Lo justo para que los pasos del perfil se pinten al saltar de uno en otro.
const profile = {
  name: 'default', description: '', listing_type: 'room', sources: ['idealista'], flat_sources: ['fotocasa', 'habitaclia'],
  flat: { ideal_rent: 1100, max_rent: 1400, assumed_bills: 120, min_bedrooms: 1, min_surface_m2: null,
          elevator_required: false, furnished: 'any' },
  destinations: [
    { name: 'Fira', lat: 41.35, lon: 2.13, max_minutes: 30, minute_weight: 2 }],
  budget: { ideal_total: 500, max_total: 650, assumed_expenses: 55 },
  household: { gender: 'female_only', ask_if_gender_unknown: true, min_score_to_ask: 60,
    no_live_in_owner: true, visits: 'preferred' },
  zones: { exclude: [], penalize: [], prefer: [] }, idealista: {},
  prefs: { max_deposit_months: null, agency_fee: 'any', registration: 'any', move_in: null, stay_months: null,
    seasonal: 'preferred', pets: 'any', smoking: 'any', no_smokers: 'any', couple: 'any', roommates_max: null,
    age_min: null, age_max: null, occupation: 'any', occupation_level: 'any', room_min_m2: null,
    private_bathroom: 'any', double_bed: 'any', exterior: 'any', amenities: {} },
  crawl: { sort: 'newest', fotocasa_sort: 'cheapest', max_pages: 3, details_to_read: 12 },
  weights: { novedad: 25 },
};

const calls: string[] = [];
beforeEach(() => {
  calls.length = 0;
  window.scrollTo = vi.fn();
  ext.status = { installed: true, outdated: false, version: '9.9.9', browser: 'chrome' };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${String(url)}`);
    const u = String(url);
    if (u.endsWith('/api/profiles')) return new Response(JSON.stringify([{ name: 'default', active: true }]));
    if (u.endsWith('/api/cities')) return new Response(JSON.stringify({ saved: [],
      active: { city: 'barcelona', name: 'Barcelona', province: 'Barcelona', center: [41.38, 2.17], areas: 19, portals: {} } }));
    if (u.endsWith('/api/meta')) return new Response(JSON.stringify({
      statuses: [], sources: ['idealista'], flat_sources: ['fotocasa'], genders: ['mixed'] }));
    if (u.endsWith('/api/profiles/active')) return new Response(JSON.stringify(profile));
    return new Response(JSON.stringify({ active: null, saved: [], provider: 'none', model: '', presets: [] }));
  });
});
afterEach(() => vi.restoreAllMocks());

test('walks through the steps, places and needs first and the extension last, and can go back', async () => {
  render(Welcome);
  expect(screen.getByRole('heading', { name: /Step 1 of 5: Your city/ })).toBeInTheDocument();
  expect(screen.getByText(/five short steps/i)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { name: /Step 2 of 5: AI \(optional\)/ })).toBeInTheDocument();
  expect(screen.getByText(/Gemini has a free tier/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('heading', { name: /Step 1 of 5/ })).toBeInTheDocument();
  // Los pasos siguientes no se saltan desde la lista.
  expect(screen.getByRole('button', { name: /What you're looking for/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: /The extension/ })).toBeDisabled();
});

test('every step but the last can be skipped for now, and the extension step offers the import', async () => {
  render(Welcome);
  for (const n of [2, 3, 4, 5]) {
    await userEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(screen.getByRole('heading', { name: new RegExp(`Step ${n} of 5`) })).toBeInTheDocument();
  }
  expect(screen.getByRole('heading', { name: /Step 5 of 5: The extension/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Skip, import a file instead' }));
  await vi.waitFor(() => expect(location.hash).toBe('#/settings/data'));
  expect(calls.some((c) => c.startsWith('PUT') && c.includes('/api/welcome'))).toBe(true);
});

test('skipping marks the welcome as done and goes to the settings', async () => {
  render(Welcome);
  await userEvent.click(screen.getByRole('button', { name: "Skip, I'll set it up myself" }));
  expect(calls.some((c) => c.startsWith('PUT') && c.includes('/api/welcome'))).toBe(true);
  expect(location.hash).toBe('#/settings');
});
