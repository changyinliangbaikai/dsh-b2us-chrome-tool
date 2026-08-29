import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: [
        'src/browser-worker/**/*.ts',
        'src/bridge/**/*.ts',
        'src/config/**/*.ts',
        'src/domain/**/*.ts',
        'src/protocol/**/*.ts',
        'src/services/**/*.ts',
        'src/settings/**/*.ts',
        'src/setup/**/*.ts',
        'src/tools/**/*.ts',
        'src/index.ts',
      ],
      exclude: [
        // Chrome-owned entrypoints and API orchestration execute only inside an
        // installed MV3 extension. Pure extension logic is unit tested, while
        // the shipping bundle is guarded by packaging tests; the real-browser
        // lane is documented separately because this runner cannot install it.
        'src/extension/**',
      ],
      thresholds: {
        perFile: true,
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
      reporter: process.env.CI
        ? ['text']
        : ['text', 'html', 'json-summary'],
    },
  },
})
