import { defineConfig } from 'vitest/config'

// Runs the package's integration suite against Payload 4. `src` and `test` are symlinks into
// packages/payload-cache; preserveSymlinks makes their bare imports (payload, @payloadcms/*)
// resolve from this directory's node_modules.
export default defineConfig({
  resolve: { preserveSymlinks: true },
  test: {
    environment: 'node',
    env: { PAYLOAD_FORCE_DRIZZLE_PUSH: 'true' },
    fileParallelism: false,
    hookTimeout: 120_000,
    include: ['test/integration/**/*.test.ts'],
    testTimeout: 300_000,
  },
})
