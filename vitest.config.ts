import { defineConfig } from 'vitest/config';

// Root config: pure domain rules (NFR-M01 coverage gate ≥ 80% on calculation + permission modules)
// and the routed API (in-memory repositories, fake Zalo bot).
export default defineConfig({
  test: {
    include: ['supabase/functions/_shared/domain/**/*.test.ts', 'supabase/functions/api/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['supabase/functions/_shared/domain/**/*.ts'],
      exclude: ['**/*.test.ts', '**/mod.ts'],
      thresholds: { lines: 80, branches: 80, functions: 80, statements: 80 },
      reporter: ['text', 'html', 'json-summary'],
    },
  },
});
