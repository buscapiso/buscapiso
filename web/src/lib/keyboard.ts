// Atajos para repasar la lista sin ratón: j/k mueven, l gusta, h oculta,
// o abre, c añade a la lista de contacto, ? enseña los atajos.
export type TriageKey = 'next' | 'prev' | 'like' | 'hide' | 'open' | 'contact' | 'help';
export const TRIAGE_KEYS: [string, TriageKey][] = [['j', 'next'], ['k', 'prev'], ['l', 'like'], ['h', 'hide'], ['o', 'open'], ['c', 'contact']];

/** Escribiendo en un campo o con un menu abierto, las teclas son para eso. */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || !!el.closest?.('[contenteditable="true"]');
}

/** La accion de una tecla, o null si hay que dejarla pasar (campos, modificadores, otras teclas). */
export function triageKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'target' | 'defaultPrevented'>): TriageKey | null {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return null;
  if (e.key === '?') return 'help';
  return TRIAGE_KEYS.find(([k]) => k === e.key.toLowerCase() && e.key === k)?.[1] ?? null;
}
