import type { Route } from '../engine/travel';
import type { Listing, Status } from './api';
import { locale, t } from './i18n';

/** El idioma de la interfaz como etiqueta para Intl: el ingles es el britanico. */
export const intlLocale = () => (locale() === 'en' ? 'en-GB' : locale());

/** Euros enteros en el idioma de la interfaz: "1.250 €", "€1,250". '?' si no hay cifra. */
export function fmtEur(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '?';
  return new Intl.NumberFormat(intlLocale(), { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);
}

/** Una fecha ISO en el idioma de la interfaz; '?' si no hay. */
export function fmtDate(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString(intlLocale()) : '?';
}

export function costLine(l: Listing): string {
  if (l.expenses === 0) return t('listing.allIncluded');
  if (l.expenses === null) return t('listing.expensesUnknown');
  return t('listing.plusExpenses', { price: fmtEur(l.price), expenses: fmtEur(l.expenses) });
}


/** "Cheaper than 80% of the 14 listings within your budget in Gràcia (median
 * 520 €)": una posicion entre lo que cabe en el presupuesto, que es lo que
 * traen los portales; no el precio de mercado. '' sin bastantes anuncios. */
export function priceLine(l: Listing): string {
  const c = l.price_context;
  if (!c) return '';
  const median = c.perM2 ? `${fmtEur(c.median)}/m²` : fmtEur(c.median);
  return t(c.perM2 ? 'listing.priceRankFlat' : 'listing.priceRank',
    { pct: Math.round(c.cheaperThan * 100), n: c.n, place: c.place, median });
}

/** En la tarjeta, solo lo que es noticia: de lo mas barato que cabe en tu presupuesto. */
export function priceTag(l: Listing): string {
  const c = l.price_context;
  return c && c.cheaperThan >= 0.75 ? t('card.cheapIn', { place: c.place }) : '';
}

export const STATUSES: Status[] = [
  'new', 'liked', 'contacted', 'visit_scheduled', 'visited', 'applied',
  'got_it', 'rejected', 'hidden', 'discarded',
];

// Colores de las lineas que conoce el grafo propio (TMB y FGC). Una linea
// sin color conocido se pinta neutra.
const LINE_COLOURS: Record<string, string> = {
  L1: '#e2231a', L2: '#93248f', L3: '#1eb53a', L4: '#f7a30e', L5: '#0078bd',
  L8: '#e46ba1', L9N: '#f68b1f', L9S: '#f68b1f', L10N: '#00a6d6', L10S: '#00a6d6',
  L11: '#91c83e',
};

export function lineChips(route: string | undefined): string[] {
  return route ? route.match(/\b(?:L\d+[NS]?|R\d+[NS]?|S\d+|T\d)\b/g) ?? [] : [];
}

export function lineColor(line: string): string | null {
  return LINE_COLOURS[line] ?? null;
}

export function scoreColor(score: number, best: number): string {
  return score >= best - Math.abs(best) / 3 ? 'var(--accent)' : 'var(--muted)';
}

const GMAPS_MODE = { transit: 'transit', walk: 'walking', bike: 'bicycling' } as const;

export function directionsUrl(from: { lat: number; lon: number }, to: { lat: number; lon: number },
                              mode: 'transit' | 'walk' | 'bike'): string {
  const q = new URLSearchParams({ api: '1', origin: `${from.lat},${from.lon}`,
    destination: `${to.lat},${to.lon}`, travelmode: GMAPS_MODE[mode] });
  return `https://www.google.com/maps/dir/?${q}`;
}

export type LegPart = { kind: 'walk' | 'bike'; text: string; color: null }
  | { kind: 'ride'; line: string; text: string; color: string | null };

/** Los tramos de un camino en pocas palabras; los paseos de 0 min sobran. */
export function legParts(route: Route): LegPart[] {
  return route.legs.filter((l) => l.mode === 'transit' || l.minutes > 0).map((l) => (l.mode === 'transit'
    ? { kind: 'ride', line: l.line, text: `${l.from} → ${l.to}, ${l.minutes} min`, color: l.color ?? lineColor(l.line) }
    : { kind: l.mode, text: `${l.mode} ${l.minutes} min`, color: null }));
}
