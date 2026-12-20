import { describe, expect, it } from 'vitest';
import { checkUncapturedSourcesWarning, detectInlineCitations } from '@distral/core';

describe('detectInlineCitations', () => {
  it('detects Linear-style issue IDs, PR refs, and GitHub/GitLab tracker URLs', () => {
    const md = [
      '# Auth Decision',
      '',
      'Tracked in [DST-99](linear://DST-99) and follow-up ATR-110.',
      'Merged in PR #214, related to (#305) and #412.',
      'See https://github.com/Distral-Docs/distral-app/pull/214 and https://gitlab.com/acme/repo/merge_requests/18.',
      'Also https://github.com/Distral-Docs/distral-app/issues/77 and https://github.com/Distral-Docs/distral-app/commit/abc123def456.',
    ].join('\n');

    const refs = detectInlineCitations(md);
    expect(refs).toEqual([
      'https://github.com/Distral-Docs/distral-app/pull/214',
      'https://gitlab.com/acme/repo/merge_requests/18',
      'https://github.com/Distral-Docs/distral-app/issues/77',
      'https://github.com/Distral-Docs/distral-app/commit/abc123def456',
      'DST-99',
      'ATR-110',
      '#214',
      '#305',
      '#412',
    ]);
  });

  it('ignores fenced code blocks, technical identifiers, Markdown headings, and HTML entities', () => {
    const md = [
      '# 214',
      '',
      'Uses UTF-8, SHA-256, ISO-8601, RFC-8414, AES-256, HMAC-256, and HTTP-2.',
      'Encoded symbol &#214; and zero color #000000.',
      '',
      '```ts',
      'const ticket = "DST-99"; // PR #214',
      '```',
      '',
      '~~~md',
      'See ATR-110 and #305',
      '~~~',
    ].join('\n');

    expect(detectInlineCitations(md)).toEqual([]);
  });
});

describe('checkUncapturedSourcesWarning', () => {
  it('returns a non-blocking warning when inline citations exist and sources is empty', () => {
    const warnings = checkUncapturedSourcesWarning(
      'Decision from [DST-99](linear://DST-99) and PR #214.',
      [],
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('DST-99');
    expect(warnings[0]).toContain('#214');
    expect(warnings[0]).toContain('sources');
  });

  it('returns no warning when sources is non-empty or no citations are found', () => {
    expect(
      checkUncapturedSourcesWarning('Decision from DST-99 and #214.', [
        { type: 'linear_issue', ref: 'DST-99' },
      ]),
    ).toEqual([]);
    expect(checkUncapturedSourcesWarning('Plain prose with SHA-256 only.', [])).toEqual([]);
  });
});
