import { mount } from 'svelte';
import '@fontsource-variable/bricolage-grotesque/standard.css';
import '@fontsource-variable/newsreader/opsz.css';
import '@fontsource-variable/newsreader/opsz-italic.css';
import '@fontsource/libre-caslon-text/400-italic.css';
import '@fontsource/atkinson-hyperlegible-next/400.css';
import '@fontsource/atkinson-hyperlegible-next/700.css';
import './app.css';
import App from './App.svelte';
import { useLocalBackend } from './lib/api';
import { cancelExtension, detectExtension, extensionFetchPage } from './lib/extension';
import { startScheduler, tick } from './engine/scheduler';
import { createBackend } from './store/backend';
import { Db } from './store/db';
import { showLoading } from './lib/boot';
import { t } from './lib/i18n';

// Sin base de datos la app no sirve: mejor un aviso claro que una pagina en blanco.
function showDbError(message: string) {
  const el = document.getElementById('app')!;
  el.replaceChildren();
  const h = document.createElement('h1'); h.textContent = t('db.error.title');
  const p = document.createElement('p'); p.textContent = t('db.error.body', { message });
  el.style.padding = '2rem'; el.append(h, p);
}

// Todo vive en este navegador: el backend es local, sobre IndexedDB.
async function start() {
  showLoading(document.getElementById('app')!);
  let db: Db;
  try { db = await Db.open(undefined, undefined, () => showDbError('blocked by another tab')); }
  catch (e) { showDbError(e instanceof Error ? e.message : String(e)); return; }
  await detectExtension();
  const backend = createBackend({ db, fetchPage: extensionFetchPage, beforeSearch: detectExtension, onStop: cancelExtension });
  useLocalBackend(backend);
  navigator.storage?.persist?.().catch(() => {});
  startScheduler(() => tick(new Date(), backend.schedule, backend.isRunning,
    (iso) => db.put('settings', iso, 'schedule_last_run'), () => backend.startSearch({})));
  const target = document.getElementById('app')!;
  target.replaceChildren();
  mount(App, { target });
}
start();

// Solo en contexto seguro (HTTPS o localhost): por la Wi-Fi de casa en HTTP el
// navegador no lo permite, y la app funciona igual sin el.
if (window.isSecureContext && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}
