// El puente solo atiende a la propia pagina, con mensajes etiquetados.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const code = readFileSync(resolve(process.cwd(), '../extension/src/bridge.js'), 'utf-8');
const sent = [];
let onDisconnect = null;
let dead = false;
globalThis.chrome = { runtime: { connect: vi.fn(() => ({
  postMessage: (m) => { if (dead) throw new Error('Attempting to use a disconnected port object'); sent.push(m); },
  onMessage: { addListener() {} }, onDisconnect: { addListener: (f) => { onDisconnect = f; } } })) } };
new Function(code)();
afterEach(() => { sent.length = 0; });

const fire = (data, init = {}) => window.dispatchEvent(new MessageEvent('message', {
  data, origin: window.location.origin, source: window, ...init }));

it('forwards a tagged request from the page itself', () => {
  fire({ buscapiso: 'request', id: 'm1', type: 'hello' });
  expect(sent).toEqual([{ id: 'm1', type: 'hello' }]);
});

it('ignores other origins, other windows and untagged messages', () => {
  fire({ buscapiso: 'request', id: 'x', type: 'fetch', url: 'https://www.idealista.com/' }, { origin: 'https://evil.example' });
  const frame = document.createElement('iframe');
  document.body.append(frame);
  fire({ buscapiso: 'request', id: 'y', type: 'fetch' }, { source: frame.contentWindow });
  fire({ id: 'z', type: 'fetch' });
  fire({ buscapiso: 'response', id: 'w', type: 'hello' });
  expect(sent).toEqual([]);
});

const answers = () => {
  const got = [];
  const on = (e) => { if (e.data?.buscapiso === 'response') got.push(e.data); };
  window.addEventListener('message', on);
  return { got, stop: () => window.removeEventListener('message', on) };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

it('fails pending fetches at once when the worker port drops', async () => {
  fire({ buscapiso: 'request', id: 'f1', type: 'fetch', url: 'https://www.idealista.com/' });
  fire({ buscapiso: 'request', id: 'f2', type: 'fetch', url: 'https://www.idealista.com/2' });
  const a = answers();
  onDisconnect();
  await tick();
  a.stop();
  expect(a.got.map((m) => ({ id: m.id, type: m.type, ok: m.ok, reason: m.reason })))
    .toEqual([{ id: 'f1', type: 'result', ok: false, reason: 'network' }, { id: 'f2', type: 'result', ok: false, reason: 'network' }]);
});

it('fails a fetch when posting to a dead port throws, and reconnects after', async () => {
  const a = answers();
  dead = true;
  fire({ buscapiso: 'request', id: 'f3', type: 'fetch', url: 'https://www.idealista.com/' });
  await tick();
  dead = false;
  fire({ buscapiso: 'request', id: 'm9', type: 'hello' });
  a.stop();
  expect(a.got).toMatchObject([{ id: 'f3', ok: false, reason: 'network' }]);
  expect(sent.at(-1)).toEqual({ id: 'm9', type: 'hello' });
});
