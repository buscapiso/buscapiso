import { t } from './i18n';

/** Algo en pantalla mientras se abre la base de datos y se busca la
 * extension, que puede tardar un par de segundos: sin esto, la pagina sale en blanco. */
export function showLoading(el: HTMLElement): void {
  const p = document.createElement('p');
  p.className = 'boot';
  p.setAttribute('role', 'status');
  p.textContent = t('app.loading');
  el.replaceChildren(p);
}
