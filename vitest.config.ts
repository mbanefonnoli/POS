import { defineConfig } from 'vitest/config';

/** e2e/ is Playwright's; vitest owns the unit and integration suites. */
export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'e2e/**'],
  },
});
