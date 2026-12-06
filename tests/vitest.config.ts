import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['integration/**/*.test.ts'],
    testTimeout: 15_000,
  },
});
