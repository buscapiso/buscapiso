import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';

// Archivos de prueba que necesitan DOMParser, document o localStorage.
const DOM_TESTS = [
  'src/routes/**/*.test.ts', 'src/lib/components/**/*.test.ts', 'src/engine/pipeline*.test.ts',
  'src/engine/sources/*.test.ts', 'src/engine/cities/cities.test.ts', 'src/store/backend.test.ts',
  'src/lib/{extension,mapPopup,sortListings,boot,keyboard,translatedLabels}.test.ts', '../extension/test/**/*.test.js',
];

export default defineConfig({
  plugins: [svelte(), svelteTesting()],
  // Se publica en https://buscapiso.github.io/buscapiso/
  base: '/buscapiso/',
  build: { outDir: 'dist', emptyOutDir: true },
  server: { fs: { allow: ['..'] } },
  test: {
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    projects: [
      // Lo que toca el DOM (componentes, rutas, lectores de paginas): jsdom.
      { extends: true, test: { name: 'dom', environment: 'jsdom', include: DOM_TESTS } },
      // El resto no necesita navegador: crear jsdom en cada archivo cuesta unos 2,7 s.
      { extends: true, test: { name: 'node', environment: 'node', include: ['src/**/*.test.ts'], exclude: DOM_TESTS } },
    ],
  },
});
