import { mapMotion } from './motion';

test('people who ask for less motion get no Leaflet animations', () => {
  expect(mapMotion(true)).toEqual({ zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false, inertia: false });
  expect(mapMotion(false)).toEqual({});
});

test('it reads the system setting by default', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('prefers-reduced-motion') }));
  expect(mapMotion().zoomAnimation).toBe(false);
  vi.unstubAllGlobals();
});
