import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'server',
    environment: 'node',
    globalSetup: ['src/test/global-setup.ts'],
    setupFiles: ['src/test/setup-db.ts'],
    include: ['src/**/*.test.ts'],
    // Database tests own the whole test database, so files must not interleave.
    fileParallelism: false,
  },
});
