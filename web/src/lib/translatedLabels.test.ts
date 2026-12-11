import { render, screen } from '@testing-library/svelte';
import ExtensionGuide from '../routes/ExtensionGuide.svelte';
import LiveCrawl from './components/LiveCrawl.svelte';
import { loadLocale, setLocale } from './i18n';

// setLocale cambia el idioma al instante y pide recargar la pagina; aqui la recarga no hace nada.
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { setLocale('en'); localStorage.removeItem('buscapiso.locale'); vi.restoreAllMocks(); });

test('the group labels that used to be hard-coded English follow the interface language', async () => {
  setLocale('es');
  await loadLocale('es');
  render(LiveCrawl, { portals: [{ name: 'idealista', state: 'reading', found: 3 }] as never, recent: [] });
  expect(screen.getByRole('list', { name: 'Portales' })).toBeInTheDocument();
  render(ExtensionGuide, { where: 'desktop' });
  expect(screen.getByRole('group', { name: 'Navegador' })).toBeInTheDocument();
});
