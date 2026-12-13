// Claves por perfil en IndexedDB: separan estados, puntuaciones y cola de contacto
// sin romper las filas antiguas (sin prefijo) que se migran al perfil activo.
import type { Derived, UserState } from '../engine/model';

const SEP = '\0';

export type ScopedUserState = UserState & { profile?: string; listingId?: string };
export type ScopedDerived = Derived & { profile?: string; listingId?: string };

export const scopedKey = (profile: string, listingId: string) => `${profile}${SEP}${listingId}`;

/** Identificador del anuncio, tanto en filas nuevas (con perfil) como en las viejas. */
export const listingIdOf = (row: { id: string; listingId?: string }): string => {
  if (row.listingId) return row.listingId;
  const i = row.id.indexOf(SEP);
  return i >= 0 ? row.id.slice(i + 1) : row.id;
};

/** Perfil al que pertenece la fila, o null si es una fila antigua sin perfil. */
export const profileOf = (row: { id: string; profile?: string }): string | null => {
  if (row.profile) return row.profile;
  const i = row.id.indexOf(SEP);
  return i >= 0 ? row.id.slice(0, i) : null;
};

export const toScopedState = (profile: string, u: UserState): ScopedUserState => ({
  ...u, id: scopedKey(profile, u.id), listingId: u.id, profile,
});

export const toPlainState = (u: ScopedUserState): UserState => ({
  id: listingIdOf(u), status: u.status, note: u.note, history: u.history,
});

export const toScopedDerived = (profile: string, d: Derived): ScopedDerived => ({
  ...d, id: scopedKey(profile, d.id), listingId: d.id, profile,
});

export const toPlainDerived = (d: ScopedDerived): Derived => {
  const { profile: _p, listingId: _l, ...rest } = d;
  return { ...rest, id: listingIdOf(d) };
};

export const profileSettingKey = (base: string, profile: string) => `${base}:${profile}`;
