import type { Listing } from './api';
import { costLine, fmtEur, intlLocale } from './format';

export interface ShortlistMeta {
  profileName: string;
  description?: string;
  city?: string;
  date?: Date;
  labels?: {
    perMonth: string;
    minutesTo: (minutes: number, place: string) => string;
    askFirst: string;
    pros: string;
    cons: string;
    checkBeforePaying: string;
    note: string;
    openListing: string;
    generatedBy: string;
    budget?: string;
  };
}

type ResolvedLabels = Required<NonNullable<ShortlistMeta['labels']>>;

const DEFAULT_LABELS: ResolvedLabels = {
  perMonth: '/month',
  minutesTo: (minutes, place) => `${minutes} min to ${place}`,
  askFirst: 'Ask first',
  pros: 'Pros',
  cons: 'Cons',
  checkBeforePaying: 'Check before paying',
  note: 'Note',
  openListing: 'Open on',
  generatedBy: 'Prepared with buscapiso',
  budget: 'Budget',
};

function resolveLabels(meta: ShortlistMeta): ResolvedLabels {
  return {
    ...DEFAULT_LABELS,
    ...meta.labels,
    budget: meta.labels?.budget ?? DEFAULT_LABELS.budget,
  };
}

function safeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function profileHeading(meta: ShortlistMeta): string | null {
  const name = meta.profileName.trim();
  return name && name !== 'Default' ? name : null;
}

function optionCount(n: number): string {
  return `${n} ${n === 1 ? 'option' : 'options'}`;
}

function displayTitle(l: Listing): string {
  return l.title.trim() || l.neighbourhood.trim() || l.municipality.trim() || l.id;
}

function locationText(l: Listing): string {
  const parts: string[] = [];
  const hood = l.neighbourhood.trim();
  const muni = l.municipality.trim();
  if (hood) parts.push(hood);
  if (muni && muni.toLowerCase() !== hood.toLowerCase()) parts.push(muni);
  return parts.join(', ');
}

function travelParts(l: Listing, labels: ResolvedLabels): string[] {
  return Object.entries(l.travel ?? {})
    .filter(([, mins]) => typeof mins === 'number' && Number.isFinite(mins))
    .map(([place, mins]) => labels.minutesTo(Math.round(mins), place));
}

function openLabel(labels: ResolvedLabels, portal: string): string {
  const p = portal.trim();
  if (labels.openListing.includes('{portal}')) {
    return labels.openListing.replace(/\{portal\}/g, p).trim();
  }
  return p ? `${labels.openListing} ${p}` : labels.openListing;
}

function cleanList(items: string[] | undefined): string[] {
  return (items ?? []).map((s) => s.trim()).filter(Boolean);
}

/**
 * Format a shortlist as clean, scannable plain text for WhatsApp.
 */
export function shortlistWhatsApp(listings: Listing[], meta: ShortlistMeta): string {
  const labels = resolveLabels(meta);
  const name = profileHeading(meta);
  const city = meta.city?.trim();
  const headerParts = [name, optionCount(listings.length), city || null].filter(Boolean);
  const blocks: string[] = [];

  const headerLines = [headerParts.join(' · ')];
  if (meta.description?.trim()) {
    headerLines.push(meta.description.trim());
  }
  blocks.push(headerLines.join('\n'));

  listings.forEach((l, i) => {
    const lines: string[] = [];
    const title = displayTitle(l);
    lines.push(`${i + 1}. ${title}`);

    const loc = locationText(l);
    if (loc && loc !== title) {
      lines.push(loc);
    }

    const total = fmtEur(l.total_cost ?? l.price);
    lines.push(`${total}${labels.perMonth} (${costLine(l)})`);

    const travel = travelParts(l, labels);
    if (travel.length > 0) {
      lines.push(travel.join(' · '));
    }

    if (l.summary?.trim()) {
      lines.push(l.summary.trim());
    }

    const ask = cleanList(l.ask);
    if (ask.length > 0) {
      lines.push(`${labels.askFirst}: ${ask.join('; ')}`);
    }

    if (l.note?.trim()) {
      lines.push(`${labels.note}: ${l.note.trim()}`);
    }

    const url = safeUrl(l.url);
    if (url) {
      lines.push(url);
    }

    blocks.push(lines.join('\n'));
  });

  return blocks.join('\n\n');
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let s = value;
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

const CSV_HEADERS = [
  'Title',
  'Portal',
  'Neighbourhood',
  'Municipality',
  'Monthly total (EUR)',
  'Rent (EUR)',
  'Bills (EUR)',
  'Score',
  'Status',
  'Travel',
  'Ask first',
  'Note',
  'URL',
];

/**
 * Format a shortlist as UTF-8 BOM CSV with RFC 4180 quoting and formula-injection neutralization.
 */
export function shortlistCsv(listings: Listing[], meta: ShortlistMeta): string {
  const labels = resolveLabels(meta);
  const rows: (string | number | null | undefined)[][] = [CSV_HEADERS];

  for (const l of listings) {
    rows.push([
      l.title ?? '',
      l.portal ?? '',
      l.neighbourhood ?? '',
      l.municipality ?? '',
      l.total_cost,
      l.price,
      l.expenses,
      l.score,
      l.status ?? '',
      travelParts(l, labels).join('; '),
      cleanList(l.ask).join('; '),
      l.note ?? '',
      safeUrl(l.url) ?? '',
    ]);
  }

  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

function renderListBlock(label: string, items: string[], cls: string): string {
  if (items.length === 0) return '';
  const lis = items.map((item) => `<li>${escHtml(item)}</li>`).join('');
  return `<div class="list-block ${cls}"><h3>${escHtml(label)}</h3><ul>${lis}</ul></div>`;
}

/**
 * Format a shortlist as a standalone, print-ready HTML document.
 */
export function shortlistHtml(listings: Listing[], meta: ShortlistMeta): string {
  const labels = resolveLabels(meta);
  const loc = intlLocale();
  const name = profileHeading(meta);
  const heading = name ?? 'Shortlist';
  const dateObj = meta.date ?? new Date();
  const dateStr = dateObj.toLocaleDateString(loc, { year: 'numeric', month: 'short', day: 'numeric' });
  const city = meta.city?.trim() || '';
  const docTitle = [heading, city, 'buscapiso'].filter(Boolean).join(' · ');

  const metaLine = [city, dateStr, optionCount(listings.length)].filter(Boolean).map(escHtml).join(' · ');

  const cardsHtml = listings
    .map((l, i) => {
      const title = displayTitle(l);
      const url = safeUrl(l.url);
      const photo = safeUrl(l.photo);
      const location = locationText(l);
      const portal = l.portal?.trim() || '';
      const total = fmtEur(l.total_cost ?? l.price);
      const bills = costLine(l);
      const travel = travelParts(l, labels);
      const pros = cleanList(l.pros);
      const cons = cleanList(l.cons);
      const scam = cleanList(l.scam_signals);
      const ask = cleanList(l.ask);
      const summary = l.summary?.trim() || '';
      const note = l.note?.trim() || '';

      const titleInner = url
        ? `<a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(title)}</a>`
        : escHtml(title);

      const mediaHtml = photo
        ? `<div class="card-media"><img src="${escHtml(photo)}" alt="${escHtml(title)}" loading="lazy"></div>`
        : '';

      const subParts = [location, portal].filter(Boolean).map(escHtml).join(' · ');
      const travelHtml = travel.length
        ? `<ul class="travel">${travel.map((t) => `<li>${escHtml(t)}</li>`).join('')}</ul>`
        : '';

      const prosConsHtml =
        pros.length || cons.length
          ? `<div class="pros-cons">${renderListBlock(labels.pros, pros, 'pros')}${renderListBlock(labels.cons, cons, 'cons')}</div>`
          : '';

      const scamHtml = scam.length
        ? `<div class="callout scam"><strong>${escHtml(labels.checkBeforePaying)}:</strong> ${scam.map(escHtml).join(' · ')}</div>`
        : '';

      const askHtml = ask.length
        ? `<div class="callout ask"><strong>${escHtml(labels.askFirst)}:</strong> ${ask.map(escHtml).join(' · ')}</div>`
        : '';

      const noteHtml = note
        ? `<div class="callout note"><strong>${escHtml(labels.note)}:</strong> ${escHtml(note)}</div>`
        : '';

      const actionHtml = url
        ? `<div class="card-actions"><a class="open-btn" href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(openLabel(labels, portal))}</a></div>`
        : '';

      return `<article class="card">
  ${mediaHtml}
  <div class="card-body">
    <div class="card-top">
      <div class="title-wrap">
        <span class="rank">#${i + 1}</span>
        <h2 class="title">${titleInner}</h2>
        ${subParts ? `<div class="place">${subParts}</div>` : ''}
      </div>
      <div class="price-wrap">
        <div class="price"><strong>${escHtml(total)}</strong><span class="per-month">${escHtml(labels.perMonth)}</span></div>
        <div class="bills">${escHtml(bills)}</div>
      </div>
    </div>
    ${travelHtml}
    ${summary ? `<p class="summary">${escHtml(summary)}</p>` : ''}
    ${prosConsHtml}
    ${scamHtml}
    ${askHtml}
    ${noteHtml}
    ${actionHtml}
  </div>
</article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="${escHtml(loc)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(docTitle)}</title>
<style>
  :root {
    --bg: #f8f4ea;
    --surface: #fffdf8;
    --ink: #181614;
    --muted: #5e564d;
    --line: #dfd6c3;
    --accent: #8b6914;
    --ok: #2e5d3b;
    --bad: #992f1b;
    --warn-bg: #fdf3dc;
    --ask-bg: #f3efe4;
    --note-bg: #f5f2ea;
    --serif: Georgia, 'Times New Roman', Times, serif;
    --sans: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 15px/1.55 var(--sans);
    -webkit-font-smoothing: antialiased;
  }
  .wrap {
    max-width: 880px;
    margin: 0 auto;
    padding: 32px 18px 48px;
  }
  .masthead {
    border-bottom: 2px solid var(--ink);
    padding-bottom: 14px;
    margin-bottom: 24px;
  }
  .kicker {
    font-size: 12px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent);
    font-weight: 700;
    margin-bottom: 4px;
  }
  .masthead h1 {
    margin: 0 0 6px;
    font-family: var(--serif);
    font-size: 30px;
    line-height: 1.15;
    font-weight: 700;
  }
  .meta-line {
    font-size: 14px;
    color: var(--muted);
  }
  .desc {
    margin: 10px 0 0;
    font-family: var(--serif);
    font-size: 16px;
    color: var(--ink);
  }
  .cards {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .card {
    display: flex;
    gap: 18px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 16px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .card-media {
    flex: 0 0 210px;
  }
  .card-media img {
    display: block;
    width: 100%;
    height: 156px;
    object-fit: cover;
    border-radius: 3px;
    border: 1px solid var(--line);
  }
  .card-body {
    flex: 1 1 auto;
    min-width: 0;
  }
  .card-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 14px;
    border-bottom: 1px solid var(--line);
    padding-bottom: 10px;
    margin-bottom: 10px;
  }
  .rank {
    display: inline-block;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--accent);
    margin-bottom: 2px;
  }
  .title {
    margin: 0;
    font-family: var(--serif);
    font-size: 20px;
    line-height: 1.25;
  }
  .title a {
    color: var(--ink);
    text-decoration: underline;
    text-decoration-color: var(--accent);
    text-underline-offset: 3px;
  }
  .place {
    margin-top: 3px;
    font-size: 13px;
    color: var(--muted);
  }
  .price-wrap {
    text-align: right;
    flex-shrink: 0;
  }
  .price strong {
    font-family: var(--serif);
    font-size: 21px;
    color: var(--ink);
  }
  .per-month {
    font-size: 13px;
    color: var(--muted);
    margin-left: 2px;
  }
  .bills {
    font-size: 12px;
    color: var(--muted);
  }
  .travel {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    list-style: none;
    padding: 0;
    margin: 0 0 10px;
    font-size: 13px;
    color: var(--ink);
  }
  .travel li {
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 3px;
    padding: 2px 8px;
  }
  .summary {
    margin: 0 0 10px;
    font-size: 14px;
  }
  .pros-cons {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
    margin-bottom: 10px;
  }
  .list-block h3 {
    margin: 0 0 4px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .list-block.pros h3 { color: var(--ok); }
  .list-block.cons h3 { color: var(--bad); }
  .list-block ul {
    margin: 0;
    padding-left: 16px;
    font-size: 13px;
  }
  .callout {
    margin-top: 8px;
    padding: 7px 10px;
    border-radius: 3px;
    font-size: 13px;
    border-left: 3px solid var(--accent);
    background: var(--ask-bg);
  }
  .callout.scam {
    background: var(--warn-bg);
    border-left-color: var(--bad);
  }
  .callout.note {
    background: var(--note-bg);
    border-left-color: var(--muted);
  }
  .card-actions {
    margin-top: 12px;
  }
  .open-btn {
    display: inline-block;
    font-size: 13px;
    font-weight: 600;
    color: var(--accent);
    text-decoration: none;
    border: 1px solid var(--accent);
    border-radius: 3px;
    padding: 5px 11px;
  }
  .doc-footer {
    margin-top: 28px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
    text-align: center;
  }
  @media (max-width: 640px) {
    .card { flex-direction: column; }
    .card-media { flex: none; }
    .card-media img { height: 200px; }
    .card-top { flex-direction: column; }
    .price-wrap { text-align: left; }
  }
  @media print {
    @page { margin: 14mm; }
    body { background: #fff; }
    .wrap { max-width: none; padding: 0; }
    .card {
      break-inside: avoid;
      page-break-inside: avoid;
      box-shadow: none;
    }
    .open-btn {
      border-color: var(--line);
    }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="masthead">
    <div class="kicker">buscapiso</div>
    <h1>${escHtml(heading)}</h1>
    <div class="meta-line">${metaLine}</div>
    ${meta.description?.trim() ? `<p class="desc">${escHtml(meta.description.trim())}</p>` : ''}
  </header>
  <main class="cards">
    ${cardsHtml}
  </main>
  <footer class="doc-footer">${escHtml(labels.generatedBy)}</footer>
</div>
</body>
</html>`;
}
