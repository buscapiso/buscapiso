// La web compilada (vite preview) en Chromium: arranca sin servidor, guarda en
// IndexedDB e importa el fichero que mandaria otra persona.
import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT = resolve(HERE, '../../extension/dist/chrome-dev');
const SITE = 'http://localhost:4173/buscapiso/';

function shareFile(): string {
  const base = { type: 'room', title: '', price: 450, expenses: 0, address: '', neighbourhood: 'Gràcia',
    municipality: 'Barcelona', lat: 41.402, lon: 2.157, approximateLocation: false, gender: 'mixed', genderConfirmed: true,
    bedrooms: 1, roommates: 2, smokingAllowed: null, ownerLivesIn: false, visitsAllowed: null, publishedText: '',
    ageDays: 1, roommateAges: '', roommateOccupation: '', atmosphere: '', couplesAllowed: null, exterior: null,
    minStayMonths: null, availableFrom: '', description: 'Habitación luminosa', photo: '', detailRead: false,
    extraNotes: '', surfaceM2: null, bathrooms: null, floor: '', elevator: null, furnished: null, city: 'barcelona',
    firstSeen: '2026-10-08T10:00:00Z', lastSeen: '2026-10-09T10:00:00Z' };
  const listings = [1, 2, 3].map((i) => ({ ...base, source: 'roomgo', sourceId: `e2e-${i}`, title: `Room number ${i}`,
    url: `https://www.roomgo.es/barcelona/e2e-${i}`, price: 400 + i * 10 }));
  const f = { format: 'buscapiso', version: 1, kind: 'share', exportedAt: '2026-10-09T12:00:00Z',
    summary: { city: 'barcelona', types: ['room'], count: 3, sources: ['roomgo'], searchedFrom: base.lastSeen, searchedTo: base.lastSeen },
    listings };
  const path = join(mkdtempSync(join(tmpdir(), 'bp-')), 'buscapiso-barcelona.json');
  writeFileSync(path, JSON.stringify(f));
  return path;
}

let ctx: BrowserContext;
test.beforeAll(async () => {
  ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'bp-')), { headless: true, channel: 'chromium',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
});
test.afterAll(async () => { await ctx?.close(); });

test('the site runs with no server, imports a shared file and scores it here', async () => {
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(SITE);
  // La primera visita empieza por la bienvenida; su primer paso ve la extension.
  await expect(page.getByRole('heading', { name: 'Welcome to buscapiso' })).toBeVisible();
  // Primero lo que buscas; la extension es el ultimo paso.
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByText(/Connected: version/)).toBeVisible();
  await page.getByRole('button', { name: "Skip, I'll set it up myself" }).click();
  // Saltar guarda que ya se vio y luego va a Ajustes: se espera a eso.
  await expect(page).toHaveURL(/#\/settings$/);
  await page.goto(`${SITE}#/`);
  // Con la extension instalada no hay aviso. Sin sitios a los que ir aun no se ofrece buscar.
  await expect(page.getByRole('link', { name: 'Add a place' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Search now' })).toHaveCount(0);
  await expect(page.getByText(/add the buscapiso extension/)).toHaveCount(0);
  await page.goto(`${SITE}#/settings/data`);
  await page.getByLabel('Choose a buscapiso file').setInputFiles(shareFile());
  await expect(page.getByText(/3 listings · Barcelona · rooms/)).toBeVisible();
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByText(/Imported: 3 new listings/)).toBeVisible();
  await page.goto(`${SITE}#/`);
  await expect(page.getByText('Room number 1')).toBeVisible();
  await expect(page.getByText('Room number 3')).toBeVisible();
  // Sigue ahi al recargar: IndexedDB.
  await page.reload();
  await expect(page.getByText('Room number 2')).toBeVisible();
  // Ordenar por precio: el mas barato (410 €) primero.
  await page.getByLabel('Sort by').selectOption({ label: 'Lowest monthly total' });
  await expect(page.locator('article', { hasText: /Room number/ }).first()).toContainText('Room number 1');
  await page.screenshot({ path: test.info().outputPath('sorted.png') });
  // Con el puntero encima, la vista previa sale al lado sin salir de la lista.
  await page.locator('article', { hasText: 'Room number 1' }).hover();
  await expect(page.getByRole('dialog', { name: 'Preview: Room number 1' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('preview.png') });
  await page.mouse.move(5, 5);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // El orden se guarda en el navegador: se deja como estaba para la prueba siguiente.
  await page.getByLabel('Sort by').selectOption({ label: 'Best match' });
  expect(errors).toEqual([]);
});

test('liked listings go to the contact list, get their message and are marked sent', async () => {
  // Sigue con los anuncios que importo la prueba anterior.
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${SITE}#/`);
  for (const n of [1, 2]) {
    await page.locator('article', { hasText: `Room number ${n}` }).getByRole('button', { name: /^Like/ }).click();
  }
  // El tercero va a la lista desde su tarjeta, sin abrirlo.
  const third = page.locator('article', { hasText: 'Room number 3' });
  await third.getByRole('button', { name: 'Contact' }).click();
  await expect(third.getByRole('button', { name: 'In contact list ✓' })).toBeVisible();
  await page.goto(`${SITE}#/?f=liked`);
  await page.getByRole('button', { name: 'Contact these 2' }).click();
  await expect(page).toHaveURL(/#\/contact$/);
  await expect(page.getByText(/It never sends anything/)).toBeVisible();
  await page.getByLabel('Your message').fill('Hola, me interesa {title} en {neighbourhood}. ¿Sigue disponible?');
  await page.getByRole('button', { name: 'Fill in my message for 3' }).click();
  await expect(page.getByLabel('Message for Room number 1'))
    .toHaveValue('Hola, me interesa Room number 1 en Gràcia. ¿Sigue disponible?');
  const first = page.getByRole('listitem').filter({ hasText: 'Room number 1' });
  await expect(first.getByRole('link', { name: 'Copy and open on roomgo' }))
    .toHaveAttribute('href', 'https://www.roomgo.es/barcelona/e2e-1');
  const shot = test.info().outputPath('contact-list.png');
  await page.screenshot({ path: shot, fullPage: true });
  await test.info().attach('contact list', { path: shot, contentType: 'image/png' });
  await first.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page.getByRole('heading', { name: 'Sent (1)' })).toBeVisible();
  await expect(page.getByText('1 of 3 sent')).toBeVisible();
  // El anuncio queda contactado, con el mensaje en su historial.
  await page.getByRole('link', { name: 'Room number 1' }).click();
  await expect(page.getByText('message sent')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a second client profile stays isolated, shows the switcher bar, and liked listings can be compared', async () => {
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${SITE}#/`);
  // Con un solo perfil no aparece la barra de perfiles.
  await expect(page.getByRole('region', { name: 'Profiles' })).toHaveCount(0);

  // Crear un perfil de cliente desde la portada (prompt).
  page.once('dialog', (d) => d.accept('Mateo'));
  await page.getByRole('button', { name: '+ New profile' }).click();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(page.getByRole('region', { name: 'Profiles' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Mateo/ })).toHaveAttribute('aria-selected', 'true');

  // En Mateo todos los anuncios importados empiezan como New (no heredan los estados de Default).
  await page.goto(`${SITE}#/`);
  await expect(page.getByText('Room number 1')).toBeVisible();
  await expect(page.getByText('Room number 2')).toBeVisible();
  await expect(page.getByText('Room number 3')).toBeVisible();

  // Marcar dos favoritos en Mateo y abrir la comparativa lado a lado + botones de dossier.
  for (const n of [1, 2]) {
    await page.locator('article', { hasText: `Room number ${n}` }).getByRole('button', { name: /^Like/ }).click();
  }
  await page.goto(`${SITE}#/?f=liked`);
  await expect(page.getByRole('button', { name: 'Copy for WhatsApp' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download dossier (HTML / PDF)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeVisible();
  for (const n of [1, 2]) {
    await page.locator('article', { hasText: `Room number ${n}` }).getByRole('button', { name: 'Compare' }).click();
  }
  await page.getByRole('button', { name: 'Compare (2)' }).click();
  await expect(page.getByRole('dialog', { name: 'Compare listings' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  // En Contacto para Mateo, el modo cliente ya esta activo y la cola esta vacia (aislada de Default).
  await page.goto(`${SITE}#/contact`);
  await expect(page.getByLabel('For a client (third person)')).toBeChecked();
  await expect(page.getByText(/The list is empty/)).toBeVisible();

  // Volver a Default desde la barra superior restaura su cola de contacto.
  await page.getByRole('tab', { name: /Default/ }).click();
  await expect(page.getByRole('heading', { name: 'Sent (1)' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('without the extension the site still opens and explains what to do', async () => {
  const plain = await chromium.launch({ headless: true });
  const page = await plain.newPage();
  await page.goto(SITE);
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByText(/Not installed in this browser yet/)).toBeVisible();
  await page.getByRole('button', { name: "Skip, I'll set it up myself" }).click();
  // Saltar guarda que ya se vio y luego va a Ajustes: se espera a eso.
  await expect(page).toHaveURL(/#\/settings$/);
  await page.goto(`${SITE}#/`);
  await expect(page.getByText(/add the buscapiso extension/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add a place' })).toBeVisible();
  await plain.close();
});
