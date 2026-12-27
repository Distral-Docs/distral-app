import { describe, expect, it } from 'vitest';
import { CASES } from '../../../actions/sync-docs/eval/cases.mjs';
import { runCase, runSeeded, scoreCase } from '../../../actions/sync-docs/eval/harness.mjs';
import { baselineResult, readRecording, replayModel } from '../../../actions/sync-docs/eval/run.mjs';
import { SEEDED } from '../../../actions/sync-docs/eval/seeded.mjs';

/**
 * Replays a real model's recorded answers through today's rules, so a change to how edits are
 * applied or refused can't quietly make the pages worse. A change to the questions needs a new
 * recording to count: see docs/evaluation.md.
 */
describe('rewrite evaluation, replayed', () => {
  it.each(CASES.map((c) => [c.id, c] as const))('%s', async (id, item) => {
    expect(scoreCase(item, await runCase(item, replayModel(readRecording(id))))).toEqual([]);
  });

  it.each(SEEDED.map((s) => [s.id, s] as const))('catches %s', async (id, seed) => {
    const model = replayModel(seed.by === 'rules' ? { model: '', answers: [] } : readRecording(`seeded-${id}`));
    const { caught } = await runSeeded(seed, CASES.find((c) => c.id === seed.case)!, model);
    expect(caught).toBe(seed.by);
  });

  it('gives no credit for leaving pages alone or adding a note', () => {
    const passes = (kind: string) => CASES.filter((c) => scoreCase(c, baselineResult(kind, c)).length === 0).length;
    expect(passes('nothing')).toBe(CASES.filter((c) => c.expect.outcome === 'no_change').length + CASES.filter((c) => c.expect.or === 'no_change').length);
    expect(passes('note')).toBeLessThanOrEqual(1);
  });
});
