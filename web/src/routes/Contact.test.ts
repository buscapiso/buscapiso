import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import Contact from './Contact.svelte';

const item = (id: string, text = '', sent_at: string | null = null) => ({
  id, text, source: text ? 'ai' : '', sent_at,
  listing: { id, title: `Room ${id}`, url: `https://www.idealista.com/inmueble/${id}/`, portal: 'idealista', total_cost: 450,
    neighbourhood: 'Gràcia', status: sent_at ? 'contacted' : 'liked', ask: ['pets'] },
});
let calls: { method: string; url: string; body: unknown }[] = [];

function serve(state: object, answers: Record<string, object> = {}) {
  calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const u = String(url), method = init?.method ?? 'GET';
    calls.push({ method, url: u, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${u}`;
    return new Response(JSON.stringify(answers[key] ?? state));
  });
}
const write = vi.fn();
beforeEach(() => {
  write.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
});
afterEach(() => { vi.restoreAllMocks(); });

test('says it never sends anything, and how to fill the list', async () => {
  serve({ about: '', profile_description: '', template: '', has_ai: false, items: [] });
  render(Contact);
  expect(await screen.findByText(/The list is empty/)).toBeInTheDocument();
  expect(screen.getByText(/It never sends anything/)).toBeInTheDocument();
});

test('writes the empty ones with AI and shows how many', async () => {
  serve({ about: '', profile_description: '', template: 'Soy Ana', has_ai: true, items: [item('a'), item('b', 'Ya escrito')] }, {
    'POST /api/contact/write': { about: '', profile_description: '', template: 'Soy Ana', has_ai: true, items: [item('a', 'Hola A'), item('b', 'Ya escrito')],
      written: 1, missing: 0, error: '' },
  });
  render(Contact);
  await userEvent.click(await screen.findByRole('button', { name: 'Write 1 with AI' }));
  expect(await screen.findByRole('status')).toHaveTextContent('1 messages written.');
  expect(screen.getByLabelText('Message for Room a')).toHaveValue('Hola A');
  expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/contact/write', body: { mode: 'ai' } });
});

test('without AI, fills in the template and points to a chat', async () => {
  serve({ about: '', profile_description: '', template: 'Hola {questions}', has_ai: false, items: [item('a')] });
  render(Contact);
  expect(await screen.findByText(/Without an AI key/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /with AI/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Fill in my message for 1' }));
  expect(calls.at(-1)).toMatchObject({ url: '/api/contact/write', body: { mode: 'template', lang: 'en' } });
});

test('copies the message and opens the listing, then marks it sent with what was in the box', async () => {
  serve({ about: '', profile_description: '', template: '', has_ai: false, items: [item('a', 'Hola')] }, {
    'POST /api/contact/items/a/sent': { about: '', profile_description: '', template: '', has_ai: false, items: [item('a', 'Hola, editado', '2026-12-11T10:00:00Z')] },
  });
  render(Contact);
  const box = await screen.findByLabelText('Message for Room a');
  const open = screen.getByRole('link', { name: 'Copy and open on idealista' });
  expect(open).toHaveAttribute('href', 'https://www.idealista.com/inmueble/a/');
  expect(open).toHaveAttribute('target', '_blank');
  open.addEventListener('click', (e) => e.preventDefault());
  await userEvent.clear(box);
  await userEvent.type(box, 'Hola, editado');
  await userEvent.click(open);
  expect(write).toHaveBeenCalledWith('Hola, editado');
  await userEvent.click(screen.getByRole('button', { name: 'Mark as sent' }));
  const sent = calls.find((c) => c.url === '/api/contact/items/a/sent');
  expect(sent?.body).toEqual({ text: 'Hola, editado' });
  const done = await screen.findByRole('heading', { name: 'Sent (1)' });
  expect(within(done.parentElement!).getByRole('link', { name: 'Room a' })).toBeInTheDocument();
  expect(screen.getByText('1 of 1 sent')).toBeInTheDocument();
});

test('copies a prompt for a chat and reads its reply back', async () => {
  serve({ about: '', profile_description: '', template: '', has_ai: false, items: [item('a')] }, {
    'POST /api/contact/prompt': { prompt: 'PROMPT', count: 1 },
    'POST /api/contact/paste': { about: '', profile_description: '', template: '', has_ai: false, items: [item('a', 'Desde el chat')], written: 1, missing: 0, error: '' },
  });
  render(Contact);
  await userEvent.click(await screen.findByText('Use a chat (Claude, ChatGPT, Gemini) instead'));
  await userEvent.click(screen.getByRole('button', { name: 'Copy the prompt' }));
  expect(write).toHaveBeenCalledWith('PROMPT');
  expect(await screen.findByRole('status')).toHaveTextContent('Copied the prompt for 1 listings.');
  await userEvent.click(screen.getByLabelText('Paste the whole reply here'));
  await userEvent.paste('{"messages": [{"id": "1", "message": "Desde el chat"}]}');
  await userEvent.click(screen.getByRole('button', { name: 'Read the reply' }));
  expect(await screen.findByDisplayValue('Desde el chat')).toBeInTheDocument();
  expect(calls.at(-1)?.body).toEqual({ text: '{"messages": [{"id": "1", "message": "Desde el chat"}]}' });
});

test('once every listing has a message, the buttons write them all again', async () => {
  serve({ about: '', profile_description: '', template: 'Hola', has_ai: true, items: [item('a', 'Uno'), item('b', 'Dos')] });
  render(Contact);
  await userEvent.click(await screen.findByRole('button', { name: 'Fill in my message for 2' }));
  expect(calls.at(-1)).toMatchObject({ url: '/api/contact/write', body: { mode: 'template', ids: ['a', 'b'], lang: 'en' } });
  await userEvent.click(screen.getByRole('button', { name: 'Write 2 with AI' }));
  expect(calls.at(-1)).toMatchObject({ url: '/api/contact/write', body: { mode: 'ai', ids: ['a', 'b'] } });
});

test('shows what went wrong', async () => {
  serve({ about: '', profile_description: '', template: '', has_ai: true, items: [item('a')] });
  render(Contact);
  await screen.findByLabelText('Message for Room a');
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'AI: quota exhausted' }), { status: 502 }));
  await userEvent.click(screen.getByRole('button', { name: 'Write 1 with AI' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('AI: quota exhausted');
});

test('with AI and something about you, it writes the missing messages as soon as it opens', async () => {
  serve({ about: 'Ana, enfermera', profile_description: '', template: '', has_ai: true, items: [item('a'), item('b', 'Ya')] }, {
    'POST /api/contact/write': { about: 'Ana, enfermera', profile_description: '', template: '', has_ai: true,
      items: [item('a', 'Hola A'), item('b', 'Ya')], written: 1, missing: 0, error: '' },
  });
  render(Contact);
  expect(await screen.findByDisplayValue('Hola A')).toBeInTheDocument();
  expect(calls.filter((c) => c.url === '/api/contact/write')).toHaveLength(1);
  expect(calls.find((c) => c.url === '/api/contact/write')?.body).toEqual({ mode: 'ai' });
  // Con IA la plantilla es opcional y va plegada; no hay boton de rellenarla.
  expect(screen.getByText('Your own message (optional)').closest('details')).not.toHaveAttribute('open');
  expect(screen.queryByRole('button', { name: /Fill in my message/ })).toBeNull();
});

test('it waits for a few lines about you, then writes', async () => {
  serve({ about: '', profile_description: '', template: '', has_ai: true, items: [item('a')] }, {
    'PUT /api/contact/about': { about: 'Ana', profile_description: '', template: '', has_ai: true, items: [item('a')] },
    'POST /api/contact/write': { about: 'Ana', profile_description: '', template: '', has_ai: true, items: [item('a', 'Hola')],
      written: 1, missing: 0, error: '' },
  });
  render(Contact);
  expect(await screen.findByText('Write a few lines about you and the AI writes every message.')).toBeInTheDocument();
  expect(calls.some((c) => c.url === '/api/contact/write')).toBe(false);
  await userEvent.type(screen.getByLabelText('About you'), 'Ana');
  await userEvent.tab();
  expect(await screen.findByDisplayValue('Hola')).toBeInTheDocument();
  expect(calls.find((c) => c.url === '/api/contact/about')?.body).toEqual({ about: 'Ana' });
});

test('the description of the search stands in for "about you"', async () => {
  serve({ about: '', profile_description: 'Busco habitación tranquila', template: '', has_ai: true, items: [] });
  render(Contact);
  expect(await screen.findByLabelText('About you')).toHaveAttribute('placeholder', 'Busco habitación tranquila');
  expect(screen.getByText(/Left empty, it uses the description of your search/)).toBeInTheDocument();
});

test('the example texts say they are examples, and the portal links do not leak the referrer', async () => {
  serve({ about: '', profile_description: '', template: '', has_ai: false, items: [item('a', 'Hello')] });
  render(Contact);
  const about = await screen.findByPlaceholderText(/^For example: Ana, 27/);
  expect(about).toBeInTheDocument();
  expect(screen.getByPlaceholderText(/^For example: Hi, I'm Ana/)).toBeInTheDocument();
  const link = screen.getByRole('link', { name: /Copy and open on/ });
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});
