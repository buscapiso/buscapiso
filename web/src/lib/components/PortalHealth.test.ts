import { render, screen } from '@testing-library/svelte';
import PortalHealth from './PortalHealth.svelte';

afterEach(() => vi.restoreAllMocks());
const serve = (rows: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(rows)));

test('lists each portal with its last good search, count and problem', async () => {
  serve([
    { portal: 'fotocasa', label: 'Fotocasa', lastOk: '2026-12-03T10:30:00Z', listings: 120, lastRun: '2026-12-03T10:30:00Z', error: null },
    { portal: 'idealista', label: 'Idealista', lastOk: null, listings: 0, lastRun: '2026-12-04T09:00:00Z', error: 'idealista is blocking us (banned)' },
  ]);
  render(PortalHealth);
  expect(await screen.findByRole('rowheader', { name: 'Fotocasa' })).toBeInTheDocument();
  expect(screen.getByText('120')).toBeInTheDocument();
  expect(screen.getByText('idealista is blocking us (banned)')).toBeInTheDocument();
  expect(screen.getByText('never')).toBeInTheDocument();
});

test('says so when no search has run yet', async () => {
  serve([]);
  render(PortalHealth);
  expect(await screen.findByText('No search has run yet.')).toBeInTheDocument();
});
