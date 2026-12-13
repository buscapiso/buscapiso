// Estado compartido de los perfiles en la interfaz: cambiar, crear o renombrar
// desde la barra superior refresca al instante Rooms, Contact, Settings y la cabecera.
import { listProfilesOverview, type ProfileOverview } from './api';

export const profileState = $state<{
  list: ProfileOverview[];
  /** Sube cada vez que cambia el perfil activo o sus conteos. */
  revision: number;
}>({
  list: [],
  revision: 0,
});

export async function refreshProfiles(): Promise<ProfileOverview[]> {
  try {
    const rows = await listProfilesOverview();
    if (Array.isArray(rows)) profileState.list = rows;
  } catch {
    // En tests de componentes que no simulan /api/profiles/overview se ignora.
  }
  return profileState.list;
}

export function bumpProfile(): void {
  profileState.revision++;
}
