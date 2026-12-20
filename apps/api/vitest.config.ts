import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

// Tests run against a real PostgreSQL (campus_test), one file at a time.
export default defineConfig({
  test: {
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://campus:campus@localhost:5432/campus_test',
      APP_DATABASE_URL: process.env.TEST_APP_DATABASE_URL ?? 'postgres://campus_app:campus_app@localhost:5432/campus_test',
      RATE_LIMIT_PER_MINUTE: '5000',
      STORAGE_DIR: join(tmpdir(), 'campus-test-storage'),
    },
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20000,
  },
})
