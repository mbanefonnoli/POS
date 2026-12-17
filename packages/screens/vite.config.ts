import { defineConfig } from 'vite';

/**
 * Rule 21: nothing on a selling screen may reach an outside website.
 * Everything is bundled and served by the hub, including the font.
 */
export default defineConfig({
  build: { target: 'es2022', outDir: 'dist', assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:4000' } },
});
