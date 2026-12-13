import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import CompareView from './CompareView.svelte';
import type { Listing } from '../api';

function makeListing(over: Partial<Listing> = {}): Listing {
  return {
    id: 'l1',
    portal: 'idealista',
    url: 'https://www.idealista.com/inmueble/1/',
    title: 'Bright room in Sants',
    type: 'room',
    price: 450,
    expenses: 50,
    total_cost: 500,
    neighbourhood: 'Sants',
    municipality: 'Barcelona',
    lat: 41.375,
    lon: 2.135,
    approximate_location: false,
    photo: '',
    description: '',
    travel: { Fira: 12.4, Catalunya: 18.2 },
    routes: { Fira: 'L1 Pl. Sants → Europa', Catalunya: 'L3 → Catalunya' },
    travel_source: 'graph',
    summary: '',
    pros: [],
    cons: [],
    red_flags: [],
    score: 87.6,
    reasons: [],
    gender: 'unknown',
    gender_confirmed: false,
    roommates: null,
    bedrooms: null,
    surface_m2: null,
    bathrooms: null,
    floor: '',
    elevator: null,
    furnished: null,
    available_from: '',
    published: '',
    also_on: [],
    status: 'new',
    note: '',
    group: 'accepted',
    first_seen: '2026-12-01',
    last_seen: '2026-12-10',
    ...over,
  };
}

test('renders comparison columns for 3 listings with cost, score, neighbourhood, travel times, pros and red flags', () => {
  const items: Listing[] = [
    makeListing({
      id: 'a',
      portal: 'idealista',
      title: 'Sunny room in Sants',
      price: 450,
      expenses: 50,
      total_cost: 500,
      score: 88.2,
      neighbourhood: 'Sants',
      municipality: 'Barcelona',
      travel: { Fira: 12.4, Catalunya: 18.6 },
      routes: { Fira: 'L1 direct', Catalunya: 'L3 direct' },
      summary: 'Quiet flat near metro.',
      pros: ['Balcony', 'Dishwasher'],
      cons: ['3rd floor without lift'],
      ask: ['bills cap'],
      scam_signals: ['Owner abroad'],
      red_flags: ['Cash deposit'],
      status: 'liked',
      note: 'Visit Tuesday 18:00',
    }),
    makeListing({
      id: 'b',
      portal: 'fotocasa',
      url: 'https://www.fotocasa.es/es/2',
      title: 'Cozy room in Gràcia',
      price: 600,
      expenses: 0,
      total_cost: 600,
      score: 79.4,
      neighbourhood: 'Gràcia',
      municipality: 'Barcelona',
      travel: { Fira: 25.1, Catalunya: 11.2 },
      routes: { Fira: 'L3 → L9S', Catalunya: 'FGC S1' },
      roommates: 2,
      bedrooms: 3,
      surface_m2: 75,
      floor: '2nd',
      elevator: true,
      furnished: true,
      pros: ['Lots of light'],
      status: 'contacted',
    }),
    makeListing({
      id: 'c',
      portal: 'badi',
      url: 'https://badi.com/room/3',
      title: 'Studio-style in Poble Sec',
      price: 420,
      expenses: null,
      total_cost: 470,
      score: 82.0,
      neighbourhood: 'Poble Sec',
      municipality: 'Barcelona',
      travel: { Fira: 15.0 },
      routes: { Fira: 'Bus H16' },
      status: 'new',
    }),
  ];

  render(CompareView, { items, onclose: vi.fn() });

  const dialog = screen.getByRole('dialog', { name: 'Compare listings' });
  expect(dialog).toHaveAttribute('aria-modal', 'true');

  // Column titles linked to listing route
  expect(screen.getByRole('link', { name: 'Sunny room in Sants' })).toHaveAttribute('href', '#/listing/a');
  expect(screen.getByRole('link', { name: 'Cozy room in Gràcia' })).toHaveAttribute('href', '#/listing/b');
  expect(screen.getByRole('link', { name: 'Studio-style in Poble Sec' })).toHaveAttribute('href', '#/listing/c');

  // Costs and cheapest highlight
  expect(screen.getByText('€500')).toBeInTheDocument();
  expect(screen.getByText('€600')).toBeInTheDocument();
  const cheapestPrice = screen.getByText('€470');
  expect(cheapestPrice.closest('td')).toHaveClass('cheapest');
  expect(screen.getByText('€500').closest('td')).not.toHaveClass('cheapest');

  // Scores and neighbourhoods
  expect(screen.getByText('88')).toBeInTheDocument();
  expect(screen.getByText('79')).toBeInTheDocument();
  expect(screen.getByText('82')).toBeInTheDocument();
  expect(screen.getByText('Sants, Barcelona')).toBeInTheDocument();
  expect(screen.getByText('Gràcia, Barcelona')).toBeInTheDocument();
  expect(screen.getByText('Poble Sec, Barcelona')).toBeInTheDocument();

  // Travel rows and shortest highlight
  const firaRow = screen.getByRole('rowheader', { name: 'Fira' }).closest('tr')!;
  expect(within(firaRow).getByText('12 min').closest('td')).toHaveClass('shortest');
  expect(within(firaRow).getByText('L1 direct')).toBeInTheDocument();
  expect(within(firaRow).getByText('25 min').closest('td')).not.toHaveClass('shortest');
  expect(within(firaRow).getByText('15 min')).toBeInTheDocument();

  const catRow = screen.getByRole('rowheader', { name: 'Catalunya' }).closest('tr')!;
  expect(within(catRow).getByText('11 min').closest('td')).toHaveClass('shortest');
  expect(within(catRow).getByText('FGC S1')).toBeInTheDocument();

  // Details, AI pros/cons, ask/red flags, status and note
  expect(screen.getByText('2 roommates')).toBeInTheDocument();
  expect(screen.getByText('3 bedrooms')).toBeInTheDocument();
  expect(screen.getByText('75 m²')).toBeInTheDocument();
  expect(screen.getByText('Quiet flat near metro.')).toBeInTheDocument();
  expect(screen.getByText('Balcony')).toBeInTheDocument();
  expect(screen.getByText('3rd floor without lift')).toBeInTheDocument();
  expect(screen.getByText('Ask first: bills cap')).toBeInTheDocument();
  expect(screen.getByText('Owner abroad')).toBeInTheDocument();
  expect(screen.getByText('Cash deposit')).toBeInTheDocument();
  expect(screen.getByText('Liked')).toBeInTheDocument();
  expect(screen.getByText('Contacted')).toBeInTheDocument();
  expect(screen.getByText('Visit Tuesday 18:00')).toBeInTheDocument();
});

test('omits optional rows when no listing has details, AI notes, checks, or notes', () => {
  const items = [
    makeListing({ id: 'a', title: 'Room A', travel: {}, routes: {} }),
    makeListing({ id: 'b', title: 'Room B', travel: {}, routes: {} }),
  ];

  render(CompareView, { items, onclose: vi.fn() });

  expect(screen.queryByRole('rowheader', { name: 'Details' })).toBeNull();
  expect(screen.queryByRole('rowheader', { name: 'AI summary' })).toBeNull();
  expect(screen.queryByRole('rowheader', { name: 'Checks' })).toBeNull();
  expect(screen.queryByRole('rowheader', { name: 'Note' })).toBeNull();
});

test('calls onremove when removing a listing and onclose on Close button, Escape, and backdrop', async () => {
  const onclose = vi.fn();
  const onremove = vi.fn();
  const items = [
    makeListing({ id: 'first', title: 'First Room' }),
    makeListing({ id: 'second', title: 'Second Room' }),
  ];

  const { container } = render(CompareView, { items, onclose, onremove });

  const removeButtons = screen.getAllByRole('button', { name: 'Remove from comparison' });
  expect(removeButtons).toHaveLength(2);
  await userEvent.click(removeButtons[1]);
  expect(onremove).toHaveBeenCalledTimes(1);
  expect(onremove).toHaveBeenCalledWith('second');

  // Clicking inside the dialog does not close it
  await userEvent.click(screen.getByText('First Room'));
  expect(onclose).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(onclose).toHaveBeenCalledTimes(1);

  await userEvent.keyboard('{Escape}');
  expect(onclose).toHaveBeenCalledTimes(2);

  const backdrop = container.querySelector('.backdrop')!;
  await userEvent.click(backdrop);
  expect(onclose).toHaveBeenCalledTimes(3);
});

test('safely suppresses non-http external URLs while keeping http/https links', () => {
  const items = [
    makeListing({ id: 'safe', portal: 'idealista', title: 'Safe', url: 'https://idealista.com/1' }),
    makeListing({ id: 'js', portal: 'fotocasa', title: 'Bad JS', url: 'javascript:alert(1)' }),
    makeListing({ id: 'data', portal: 'badi', title: 'Bad Data', url: 'data:text/html,<script>' }),
  ];

  render(CompareView, { items, onclose: vi.fn() });

  const safeLink = screen.getByRole('link', { name: 'Open on idealista' });
  expect(safeLink).toHaveAttribute('href', 'https://idealista.com/1');
  expect(safeLink).toHaveAttribute('rel', 'noopener noreferrer');

  expect(screen.queryByRole('link', { name: 'Open on fotocasa' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Open on badi' })).toBeNull();
});
