import { describe, expect, test } from 'vitest';
import type { Listing } from './api';
import { shortlistCsv, shortlistHtml, shortlistWhatsApp, type ShortlistMeta } from './exportShortlist';

function makeListing(overrides: Partial<Listing> = {}): Listing {
  return {
    id: 'l-1',
    portal: 'Idealista',
    url: 'https://www.idealista.com/inmueble/12345/',
    title: 'Sunny room near Fontana',
    type: 'room',
    price: 470,
    expenses: 50,
    total_cost: 520,
    neighbourhood: 'Gràcia',
    municipality: 'Barcelona',
    lat: 41.402,
    lon: 2.156,
    approximate_location: false,
    photo: 'https://img.idealista.com/room-1.jpg',
    description: 'Full description',
    travel: { UB: 18, Sants: 12 },
    routes: {},
    travel_source: 'transitous',
    summary: 'Bright room with balcony and quiet flatmates.',
    pros: ['Lots of light', 'Near metro L3'],
    cons: ['Third floor without lift'],
    red_flags: [],
    ask: ['Are utilities capped?'],
    scam_signals: ['Verify contract before paying deposit'],
    score: 88,
    reasons: [],
    gender: 'mixed',
    gender_confirmed: true,
    roommates: 2,
    bedrooms: 3,
    surface_m2: 85,
    bathrooms: 1,
    floor: '3',
    elevator: false,
    furnished: true,
    available_from: '2026-09-01',
    published: '2026-08-20',
    also_on: [],
    status: 'liked',
    note: 'Visit scheduled Tuesday 18:00',
    group: 'accepted',
    first_seen: '2026-08-20T10:00:00Z',
    last_seen: '2026-08-21T10:00:00Z',
    ...overrides,
  };
}

describe('shortlistWhatsApp', () => {
  test('formats named client with all optional fields', () => {
    const listings = [
      makeListing(),
      makeListing({
        id: 'l-2',
        title: 'Quiet room in Eixample',
        neighbourhood: 'Eixample',
        price: 550,
        expenses: 0,
        total_cost: 550,
        travel: {},
        summary: '',
        ask: [],
        note: '',
        url: 'https://www.fotocasa.es/es/alquiler/999',
      }),
    ];
    const meta: ShortlistMeta = {
      profileName: 'Mateo',
      city: 'Barcelona',
      description: 'Autumn semester rooms',
    };

    const out = shortlistWhatsApp(listings, meta);
    const lines = out.split('\n');

    expect(lines[0]).toBe('Mateo · 2 options · Barcelona');
    expect(lines[1]).toBe('Autumn semester rooms');

    expect(out).toContain('1. Sunny room near Fontana');
    expect(out).toContain('Gràcia, Barcelona');
    expect(out).toContain('€520/month (€470 + €50 bills)');
    expect(out).toContain('18 min to UB · 12 min to Sants');
    expect(out).toContain('Bright room with balcony and quiet flatmates.');
    expect(out).toContain('Ask first: Are utilities capped?');
    expect(out).toContain('Note: Visit scheduled Tuesday 18:00');
    expect(out).toContain('\nhttps://www.idealista.com/inmueble/12345/\n');

    expect(out).toContain('2. Quiet room in Eixample');
    expect(out).toContain('€550/month (bills included)');
    expect(out.endsWith('https://www.fotocasa.es/es/alquiler/999')).toBe(true);
  });

  test('omits Default profile name, falls back to neighbourhood when title is empty, and drops unsafe URLs', () => {
    const listing = makeListing({
      title: '',
      neighbourhood: 'Sants',
      municipality: 'Barcelona',
      travel: {},
      summary: '',
      ask: undefined,
      note: '',
      url: 'javascript:alert(1)',
    });

    const out = shortlistWhatsApp([listing], { profileName: 'Default' });

    expect(out.split('\n')[0]).toBe('1 option');
    expect(out).not.toContain('Default');
    expect(out).toContain('1. Sants');
    expect(out).toContain('Sants, Barcelona');
    expect(out).not.toContain('Ask first:');
    expect(out).not.toContain('Note:');
    expect(out).not.toContain('javascript:');
  });
});

describe('shortlistCsv', () => {
  test('starts with UTF-8 BOM and writes expected header columns', () => {
    const csv = shortlistCsv([makeListing()], { profileName: 'Mateo' });

    expect(csv.startsWith('\uFEFF')).toBe(true);
    const firstLine = csv.slice(1).split('\n')[0];
    expect(firstLine).toBe(
      'Title,Portal,Neighbourhood,Municipality,Monthly total (EUR),Rent (EUR),Bills (EUR),Score,Status,Travel,Ask first,Note,URL',
    );
  });

  test('escapes commas, quotes, newlines per RFC 4180 and neutralizes formula injection', () => {
    const tricky = makeListing({
      title: '=SUM(A1:A2)',
      portal: '+cmd',
      neighbourhood: 'Gràcia, "Upper"',
      municipality: '-Barcelona',
      note: '@mention\nSecond "line"\rthird',
      ask: ['=EVIL()', 'Regular question'],
      score: -10,
    });
    const tabAndCr = makeListing({
      title: '\tTabbed title',
      note: '\rCarriage note',
    });

    const csv = shortlistCsv([tricky, tabAndCr], { profileName: 'Mateo' });
    const body = csv.slice(1);

    expect(body).toContain("'=SUM(A1:A2)");
    expect(body).toContain("'+cmd");
    expect(body).toContain('"Gràcia, ""Upper"""');
    expect(body).toContain("'-Barcelona");
    // Numeric score stays numeric rather than formula-prefixed
    expect(body).toContain(',-10,');
    expect(body).toContain('"\'@mention\nSecond ""line""\rthird"');
    expect(body).toContain("'=EVIL(); Regular question");
    expect(body).toContain("'\tTabbed title");
    expect(body).toContain('"\'\rCarriage note"');
  });

  test('handles null/empty values cleanly and strips unsafe URLs', () => {
    const empty = makeListing({
      title: '',
      portal: '',
      neighbourhood: '',
      municipality: '',
      price: null,
      expenses: null,
      total_cost: null,
      travel: {},
      ask: [],
      note: '',
      url: 'data:text/html,<script>alert(1)</script>',
      score: 0,
    });

    const csv = shortlistCsv([empty], { profileName: 'Default' });
    const rows = csv.slice(1).split('\n');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toBe(',,,,,,,0,liked,,,,');
  });
});

describe('shortlistHtml', () => {
  test('renders standalone editorial HTML document with print rules and listing details', () => {
    const date = new Date('2026-09-01T12:00:00Z');
    const html = shortlistHtml([makeListing()], {
      profileName: 'Mateo',
      city: 'Barcelona',
      description: 'Top picks for September',
      date,
    });

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('#f8f4ea');
    expect(html).toContain('#181614');
    expect(html).toContain('#8b6914');
    expect(html).toContain('@media print');
    expect(html).toContain('break-inside: avoid');

    expect(html).toContain('Mateo');
    expect(html).toContain('Barcelona');
    expect(html).toContain('Top picks for September');
    expect(html).toContain('#1');
    expect(html).toContain('https://img.idealista.com/room-1.jpg');
    expect(html).toContain('Sunny room near Fontana');
    expect(html).toContain('Gràcia, Barcelona');
    expect(html).toContain('€520');
    expect(html).toContain('18 min to UB');
    expect(html).toContain('Lots of light');
    expect(html).toContain('Third floor without lift');
    expect(html).toContain('Check before paying');
    expect(html).toContain('Verify contract before paying deposit');
    expect(html).toContain('Ask first');
    expect(html).toContain('Are utilities capped?');
    expect(html).toContain('Visit scheduled Tuesday 18:00');
    expect(html).toContain('Open on Idealista');
  });

  test('escapes XSS payloads and strips non-http(s) href/img URLs', () => {
    const xssListing = makeListing({
      title: '<script>alert("xss")</script>',
      neighbourhood: 'Gràcia & "Raval" <img src=x onerror=alert(1)>',
      municipality: "L'Hospitalet",
      portal: 'Portal<b>1</b>',
      url: 'javascript:alert(document.cookie)',
      photo: 'javascript:alert(1)',
      summary: '<svg onload="alert(1)">',
      pros: ['<b>Bold</b> & "quoted"'],
      cons: ["It's risky <script>"],
      scam_signals: ['<iframe src="evil">'],
      ask: ['"onerror=alert(1)'],
      note: '<img src=x onerror=alert(2)>',
      travel: { '<UB>': 15 },
    });

    const html = shortlistHtml([xssListing], {
      profileName: '<script>evil()</script>',
      description: '"onerror=alert(1) & <tag>',
      city: "Barce'lona",
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<img ');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('javascript:');

    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;script&gt;evil()&lt;/script&gt;');
    expect(html).toContain('&quot;onerror=alert(1) &amp; &lt;tag&gt;');
    expect(html).toContain('Barce&#39;lona');
    expect(html).toContain('L&#39;Hospitalet');
    expect(html).toContain('15 min to &lt;UB&gt;');
  });

  test('escapes quotes inside valid https URLs to prevent attribute breakout', () => {
    const listing = makeListing({
      url: 'https://example.com/?q="><script>alert(1)</script>',
      photo: 'https://example.com/a.jpg?x="onerror="alert(1)',
    });

    const html = shortlistHtml([listing], { profileName: 'Mateo' });

    expect(html).not.toContain('"><script>');
    expect(html).not.toContain('"onerror="alert(1)');
    expect(html).toContain('href="https://example.com/?q=&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(html).toContain('src="https://example.com/a.jpg?x=&quot;onerror=&quot;alert(1)"');
  });
});
