import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@openaccess-guard/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@openaccess-guard/parser-static': path.resolve(rootDir, 'packages/parser-static/src/index.ts'),
      '@openaccess-guard/reporters': path.resolve(rootDir, 'packages/reporters/src/index.ts'),
      '@openaccess-guard/cli': path.resolve(rootDir, 'packages/cli/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
  },
});
