import type { Listing } from './api';

/** Orden de la lista: la puntuacion, o un dato concreto. `travel:<sitio>` es el tiempo hasta ese sitio. */
export type SortKey = 'score' | 'price' | 'newest' | 'size' | `travel:${string}`;

const KEY = 'buscapiso.sort';

/** El orden guardado en este navegador; 'score' si no hay o ya no vale. */
export function storedSort(valid: SortKey[]): SortKey {
  let s: string | null = null;
  try { s = localStorage.getItem(KEY); } catch { /* sin almacenamiento */ }
  return valid.includes(s as SortKey) ? (s as SortKey) : 'score';
}
export function storeSort(s: SortKey) {
  try { localStorage.setItem(KEY, s); } catch { /* solo esta vez */ }
}

/** Un valor por anuncio, menor primero; null va al final. */
function value(l: Listing, key: SortKey): number | null {
  if (key === 'price') return l.total_cost;
  if (key === 'newest') { const t = Date.parse(l.first_seen); return Number.isNaN(t) ? null : -t; }
  if (key === 'size') return l.surface_m2 === null ? null : -l.surface_m2;
  if (key.startsWith('travel:')) return l.travel[key.slice('travel:'.length)] ?? null;
  return -l.score;
}

/** Una copia ordenada; a igualdad, mejor puntuacion primero. */
export function sortListings(ls: Listing[], key: SortKey): Listing[] {
  return [...ls].sort((a, b) => {
    const x = value(a, key), y = value(b, key);
    if (x !== y) {
      if (x === null) return 1;
      if (y === null) return -1;
      return x - y;
    }
    return b.score - a.score;
  });
}
