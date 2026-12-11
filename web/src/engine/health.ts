// Salud de cada portal: que dio la ultima busqueda y cuando fue la ultima buena.
// Convierte el aviso silencioso de "0 anuncios" en algo que se ve.
export interface PortalHealth {
  /** Ultima busqueda que leyo anuncios de este portal. */
  lastOk: string | null;
  /** Anuncios leidos en la ultima busqueda. */
  listings: number;
  /** Ultima busqueda en que se intento. */
  lastRun: string;
  /** Lo que fallo en la ultima busqueda, o null. */
  error: string | null;
}
export type HealthMap = Record<string, PortalHealth>;
/** Lo que un portal dio en una busqueda. */
export interface PortalRun { found: number; error: string | null }

/** Anade el resultado de una busqueda al estado guardado; los portales que no se buscaron no cambian. */
export function mergeHealth(prev: HealthMap, run: Record<string, PortalRun>, at: string): HealthMap {
  const out: HealthMap = { ...prev };
  for (const [name, r] of Object.entries(run)) {
    out[name] = {
      lastOk: r.found > 0 ? at : prev[name]?.lastOk ?? null,
      listings: r.found, lastRun: at,
      error: r.error ?? (r.found === 0 ? 'read 0 listings: the portal may have changed or be blocking' : null),
    };
  }
  return out;
}
