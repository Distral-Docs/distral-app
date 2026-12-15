import { describe, expect, it } from 'vitest';
import { reconcileMarkdownThreeWay } from '../src/reconciler.js';
import { MERGE_CASES } from './merge-eval/cases.js';
import { scoreCase } from './merge-eval/score.js';

/**
 * The merge-step pass bar. Every case must merge the way a careful human would:
 * no text silently lost, no human:lock block broken, no conflict markers in a
 * clean result, and real disagreements surfaced as conflicts.
 */
describe('merge-step evaluation corpus', () => {
  it('has a realistic number of cases', () => {
    expect(MERGE_CASES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(MERGE_CASES.map((c) => c.id)).size).toBe(MERGE_CASES.length);
  });

  for (const c of MERGE_CASES) {
    it(`${c.id}: ${c.title}`, () => {
      const result = reconcileMarkdownThreeWay({
        baseBody: c.base,
        currentBody: c.current,
        incomingBody: c.incoming,
        filePath: `wiki/eval/${c.id}.md`,
        baseRevision: 'base0000000',
        currentRevision: 'curr0000000',
      });
      const score = scoreCase(c, result);
      expect(score.failures).toEqual([]);
    });
  }
});
