import { describe, expect, it } from 'vitest';
import {
  extractSearchTermsFromFiles,
  matchCodePathPattern,
  normalizeCodePathPattern,
  normalizeCodePaths,
} from '../src/code-paths.js';

describe('code-paths helpers', () => {
  it('normalizes and deduplicates code_paths patterns', () => {
    expect(normalizeCodePathPattern('./src\\auth/**')).toBe('src/auth/**');
    expect(normalizeCodePathPattern(' distral-cloud:./infra/tenant-host/** ')).toBe(
      'distral-cloud:infra/tenant-host/**',
    );
    expect(
      normalizeCodePaths([
        'src/auth/**',
        './src/auth/**',
        '  ',
        'distral-cloud:/infra/tenant-host/**',
        'distral-cloud:infra/tenant-host/**',
      ]),
    ).toEqual(['src/auth/**', 'distral-cloud:infra/tenant-host/**']);
  });

  it('matches globs including **, **/, *, ? and escapes regex characters', () => {
    expect(matchCodePathPattern('src/auth/**', 'src/auth/oidc.ts')).toBe(true);
    expect(matchCodePathPattern('src/auth/**', 'src/auth')).toBe(true);
    expect(matchCodePathPattern('src/auth/**', 'src/auth/sub/deep.ts')).toBe(true);
    expect(matchCodePathPattern('src/**/*.ts', 'src/index.ts')).toBe(true);
    expect(matchCodePathPattern('src/**/*.ts', 'src/a/b/c.ts')).toBe(true);
    expect(matchCodePathPattern('src/**/*.ts', 'src/a/b/c.md')).toBe(false);
    expect(matchCodePathPattern('src/*.ts', 'src/a/b.ts')).toBe(false);
    expect(matchCodePathPattern('src/file?.ts', 'src/file1.ts')).toBe(true);
    expect(matchCodePathPattern('src/file?.ts', 'src/file12.ts')).toBe(false);
    expect(matchCodePathPattern('src/[id]/page.tsx', 'src/[id]/page.tsx')).toBe(true);
    expect(matchCodePathPattern('src/[id]/page.tsx', 'src/i/page.tsx')).toBe(false);
  });

  it('handles repo-qualified patterns and org/repo matching', () => {
    expect(
      matchCodePathPattern('distral-cloud:infra/tenant-host/**', 'infra/tenant-host/tenantctl', 'Distral-Docs/distral-cloud'),
    ).toBe(true);
    expect(
      matchCodePathPattern('distral-cloud:infra/tenant-host/**', 'infra/tenant-host/tenantctl', 'distral-cloud'),
    ).toBe(true);
    expect(
      matchCodePathPattern('distral-cloud:infra/tenant-host/**', 'infra/tenant-host/tenantctl', 'Distral-Docs/distral-app'),
    ).toBe(false);
    expect(
      matchCodePathPattern('distral-cloud:infra/tenant-host/**', 'distral-cloud/infra/tenant-host/tenantctl'),
    ).toBe(true);
    expect(
      matchCodePathPattern('distral-cloud:infra/tenant-host/**', 'infra/tenant-host/tenantctl'),
    ).toBe(false);
    expect(
      matchCodePathPattern('docs/**', 'docs/auto-sync.md', 'Distral-Docs/distral-app'),
    ).toBe(true);
  });

  it('extracts meaningful fallback search terms from file paths', () => {
    expect(
      extractSearchTermsFromFiles(
        ['apps/server/src/auth/oidc.ts', 'packages/core/src/policy.ts', 'docs/auto-sync.md'],
        'Distral-Docs/distral-app',
      ),
    ).toEqual(['distral', 'auth', 'oidc', 'policy', 'auto', 'sync']);
  });
});
