import { defineConfig } from 'vitest/config'

export default defineConfig({
  envDir: false,
  test: {
    include: ['scripts/**/*.test.ts', 'server/test/**/*.test.ts', 'web/src/**/*.test.tsx'],
    allowOnly: false,
  },
})
