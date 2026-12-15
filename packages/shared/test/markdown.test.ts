import { describe, expect, it } from 'vitest';
import {
  ValidationError,
  assertNewPagePath,
  chunkMarkdownByHeadings,
  derivePageIdFromPath,
  extractWikilinks,
  normalizeWikiPath,
  parseCanonicalMarkdown,
  serializeCanonicalMarkdown,
  validateHumanLocksPreserved,
} from '@distral/shared';

describe('shared markdown & schema utilities', () => {
  it('round-trips canonical YAML frontmatter and markdown body', () => {
    const now = '2026-12-14T20:00:00.000Z';
    const raw = serializeCanonicalMarkdown(
      {
        id: 'dst_heimdall_arch',
        title: 'Heimdall Architecture',
        workspace: 'heimdall',
        page_type: 'architecture',
        status: 'active',
        tags: ['architecture', 'core'],
        created_at: now,
        updated_at: now,
        sources: [{ type: 'linear_issue', ref: 'ATR-50' }],
        related: ['wiki/heimdall/ontology.md'],
        supersedes: [],
        superseded_by: null,
        superseded_decisions: [],
        last_modified_by: { actor: 'antigravity', client: 'antigravity', task_ref: 'ATR-50' },
      },
      '# Overview\n\nSystem boundaries and [[wiki/heimdall/ontology|ontology]].\n',
    );

    const parsed = parseCanonicalMarkdown(raw);
    expect(parsed.frontmatter.id).toBe('dst_heimdall_arch');
    expect(parsed.frontmatter.workspace).toBe('heimdall');
    expect(parsed.frontmatter.sources[0]?.ref).toBe('ATR-50');
    expect(parsed.body).toContain('# Overview');
    expect(extractWikilinks(parsed.body)).toEqual(['wiki/heimdall/ontology']);
  });

  it('rejects path traversal and unsafe wiki paths', () => {
    expect(normalizeWikiPath('heimdall/arch')).toBe('wiki/heimdall/arch.md');
    expect(normalizeWikiPath('/wiki/heimdall/arch.md')).toBe('wiki/heimdall/arch.md');
    expect(() => normalizeWikiPath('../etc/passwd')).toThrow(ValidationError);
    expect(() => normalizeWikiPath('wiki/.git/config.md')).toThrow(ValidationError);
    expect(() => normalizeWikiPath('wiki/_schema/policy.md')).toThrow(ValidationError);
    expect(() => normalizeWikiPath('wiki/bad\0path.md')).toThrow(ValidationError);
  });

  it('derives deterministic valid page IDs', () => {
    expect(derivePageIdFromPath('wiki/heimdall/Auth Flow.md')).toBe('dst_heimdall_auth_flow');
  });

  it('chunks markdown by headings while ignoring headings inside fenced code blocks', () => {
    const md = [
      '# Top Title',
      'Intro paragraph.',
      '',
      '## Auth Layer',
      '```bash',
      '# comment inside code block should not split',
      'echo hi',
      '```',
      '',
      '### PKCE',
      'Uses S256.',
    ].join('\n');

    const chunks = chunkMarkdownByHeadings(md);
    expect(chunks.map((c) => c.headingPath)).toEqual([
      'Top Title',
      'Top Title > Auth Layer',
      'Top Title > Auth Layer > PKCE',
    ]);
    expect(chunks[1]?.content).toContain('# comment inside code block');
  });

  it('validates <!-- human:lock --> blocks are preserved verbatim', () => {
    const oldBody = [
      '# Spec',
      '<!-- human:lock -->',
      'Do not alter this pricing table.',
      '<!-- /human:lock -->',
      'Editable section.',
    ].join('\n');

    const validNew = oldBody.replace('Editable section.', 'Updated editable section.');
    expect(validateHumanLocksPreserved(oldBody, validNew)).toEqual({
      valid: true,
      violatedBlocks: [],
    });

    const invalidNew = oldBody.replace('Do not alter this pricing table.', 'Changed!');
    expect(validateHumanLocksPreserved(oldBody, invalidNew)).toEqual({
      valid: false,
      violatedBlocks: [0],
    });
  });

  it('rejects nameless or hidden file names for new pages but still reads them', () => {
    expect(normalizeWikiPath('lantern/')).toBe('wiki/lantern/.md');
    for (const bad of ['lantern/', 'wiki/lantern/.md', 'wiki/lantern/..md', 'wiki/lantern/_.md', 'wiki/.cache/a.md']) {
      expect(() => assertNewPagePath(bad)).toThrow(ValidationError);
    }
    expect(assertNewPagePath('lantern/release-plan')).toBe('wiki/lantern/release-plan.md');
    expect(assertNewPagePath('wiki/lantern/v2.md')).toBe('wiki/lantern/v2.md');
  });
});
