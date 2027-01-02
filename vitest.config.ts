import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: '@distral/shared', replacement: path.resolve(__dirname, 'packages/shared/src/index.ts') },
      { find: '@distral/core', replacement: path.resolve(__dirname, 'packages/core/src/index.ts') },
      // The SDK's examples import it by its package name, as an extension would.
      { find: '@distral/extension-sdk', replacement: path.resolve(__dirname, 'sdk/extension-sdk/src/index.ts') },
      // ee/ packages use the server and each other by package name, as an Enterprise build does.
      { find: /^@distral\/server\/(.+)$/, replacement: path.resolve(__dirname, 'apps/server/src/$1.ts') },
      { find: /^@distral\/ee-([a-z]+)$/, replacement: path.resolve(__dirname, 'ee/packages/$1/src/index.ts') },
    ],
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
