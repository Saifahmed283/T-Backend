import { defineConfig } from 'vitest/config'

// Database-free regression checks. Never loads test/setup.ts, .env, migrations
// or the shared test database; integration tests retain their separate config.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/unit/**/*.test.ts'],
    testTimeout: 10_000,
    maxWorkers: 2,
    restoreMocks: true,
  },
})
