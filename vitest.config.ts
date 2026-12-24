import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@distral/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@distral/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
      // The SDK's examples import it by its package name, as an extension would.
      '@distral/extension-sdk': path.resolve(__dirname, 'sdk/extension-sdk/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'packages/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
      'ee/packages/*/test/**/*.test.ts',
      'sdk/*/test/**/*.test.ts',
    ],
    testTimeout: 30000,
    // Keep test output readable: access logs are info, failures still show.
    env: { LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn' },
  },
});
