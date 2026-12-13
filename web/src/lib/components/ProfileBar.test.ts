import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import ProfileBar from './ProfileBar.svelte';
import { profileState } from '../profileState.svelte';
import type { ProfileOverview } from '../api';

const row = (name: string, active: boolean, over: Partial<ProfileOverview> = {}): ProfileOverview => ({
  name, active, city: 'barcelona', listing_type: 'room', budget_max: 650, description: '',
  destinations: ['Fira'], counts: { new: 3, liked: 1, progress: 0, hidden: 0 },
  contact_pending: 0, role: 'self', ...over,
});

beforeEach(() => {
  profileState.list = [];
  profileState.revision = 0;
});
afterEach(() => { vi.restoreAllMocks(); });

test('stays hidden when there is only one profile (personal use)', () => {
  profileState.list = [row('Default', true)];
  const { container } = render(ProfileBar);
  expect(container.querySelector('[role="region"]')).toBeNull();
});

test('shows profile tabs with counts and switches active profile on click', async () => {
  profileState.list = [
    row('Lucía', true, { counts: { new: 4, liked: 2, progress: 1, hidden: 0 } }),
    row('Mateo', false, { budget_max: 750, destinations: ['UB'], counts: { new: 9, liked: 0, progress: 0, hidden: 0 } }),
  ];
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const u = String(url);
    calls.push(`${init?.method ?? 'GET'} ${u}`);
    if (u.endsWith('/activate')) return new Response(JSON.stringify([{ name: 'Lucía', active: false }, { name: 'Mateo', active: true }]));
    if (u.endsWith('/overview')) return new Response(JSON.stringify([
      row('Lucía', false), row('Mateo', true, { budget_max: 750, destinations: ['UB'] }),
    ]));
    return new Response(JSON.stringify({}));
  });

  render(ProfileBar);
  const lucia = screen.getByRole('tab', { name: /Lucía/ });
  const mateo = screen.getByRole('tab', { name: /Mateo/ });
  expect(lucia).toHaveAttribute('aria-selected', 'true');
  expect(lucia).toHaveTextContent('★ 2');
  expect(mateo).toHaveTextContent('9');

  await userEvent.click(mateo);
  expect(calls).toContain('POST /api/profiles/Mateo/activate');
  expect(profileState.revision).toBe(1);

  await userEvent.click(screen.getByRole('button', { name: 'All profiles' }));
  expect(screen.getByRole('table')).toHaveTextContent('UB');
});
