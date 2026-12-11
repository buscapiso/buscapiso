/** La lista nueva, pero con el mismo objeto de antes para cada elemento que no
 * cambio: las tarjetas y las chinchetas del mapa solo se rehacen si hace falta.
 * Si no cambio nada devuelve `prev` tal cual, y quien la guarda no dispara nada. */
export function reuseUnchanged<T extends { id: string }>(prev: T[] | null, next: T[]): T[] {
  if (!prev) return next;
  const old = new Map(prev.map((x) => [x.id, x]));
  let same = prev.length === next.length;
  const out = next.map((x, i) => {
    const o = old.get(x.id);
    const keep = o && (o === x || JSON.stringify(o) === JSON.stringify(x)) ? o : x;
    if (keep !== prev[i]) same = false;
    return keep;
  });
  return same ? prev : out;
}
