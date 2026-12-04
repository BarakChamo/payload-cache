import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          environment: 'node',
          include: ['test/unit/**/*.test.ts'],
          name: 'unit',
        },
      },
      {
        test: {
          environment: 'node',
          // Several Payload instances share one process; Drizzle otherwise skips the
          // dev-schema push for every instance after the first.
          env: { PAYLOAD_FORCE_DRIZZLE_PUSH: 'true' },
          fileParallelism: false,
          hookTimeout: 120_000,
          include: ['test/integration/**/*.test.ts'],
          name: 'integration',
          testTimeout: 300_000,
        },
      },
    ],
  },
})
