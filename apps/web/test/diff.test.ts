import { describe, expect, it } from 'vitest';
import { computeUnifiedDiff } from '@distral/core';
import { countChanges, parseUnifiedDiff } from '../src/ui/diff';

describe('parseUnifiedDiff', () => {
  it('numbers lines by their place in the page, not in the patch', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f'].join('\n');
    const rows = parseUnifiedDiff(computeUnifiedDiff(before, before.replace('e', 'E'), 'wiki/x.md'));
    expect(rows[0]).toEqual({ kind: 'file', text: 'wiki/x.md' });
    expect(rows.find((r) => r.kind === 'removed')).toMatchObject({ text: 'e', oldLine: 5 });
    expect(rows.find((r) => r.kind === 'added')).toMatchObject({ text: 'E', newLine: 5 });
    expect(countChanges(rows)).toEqual({ added: 1, removed: 1 });
  });

  it('keeps content that looks like a file header', () => {
    const rows = parseUnifiedDiff('--- a/x.md\n+++ b/x.md\n@@ -1,2 +1,2 @@\n--- old rule\n+++ new rule\n same');
    expect(rows.slice(2)).toEqual([
      { kind: 'removed', text: '-- old rule', oldLine: 1, newLine: null },
      { kind: 'added', text: '++ new rule', oldLine: null, newLine: 1 },
      { kind: 'context', text: 'same', oldLine: 2, newLine: 2 },
    ]);
  });

  it('names each file of a git diff, including a deleted one', () => {
    const git = [
      'diff --git a/wiki/a.md b/wiki/a.md', 'index 1..2 100644', '--- a/wiki/a.md', '+++ b/wiki/a.md', '@@ -1 +1 @@', '-x', '+y',
      '\\ No newline at end of file',
      'diff --git a/wiki/b.md b/wiki/b.md', 'deleted file mode 100644', '--- a/wiki/b.md', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone',
    ].join('\n');
    const rows = parseUnifiedDiff(git);
    expect(rows.filter((r) => r.kind === 'file').map((r) => r.text)).toEqual(['wiki/a.md', 'wiki/b.md']);
    expect(countChanges(rows)).toEqual({ added: 1, removed: 2 });
  });
});
