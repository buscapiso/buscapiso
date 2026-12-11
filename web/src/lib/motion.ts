/** Opciones de Leaflet sin animaciones propias (son de JS: el CSS no las apaga)
 * para quien pide menos movimiento en su sistema. */
export const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function mapMotion(reduced = reducedMotion()) {
  return reduced ? { zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false, inertia: false } : {};
}
