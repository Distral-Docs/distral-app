import { describe, expect, it } from 'vitest';
import { runRouteEval } from './route-eval/run.js';

/**
 * Routing pass bar: suggest_route puts the right page first and does not tell
 * the agent to create a new page for at least 80% of updates, and proposes a
 * new page for at least 75% of genuinely new topics.
 */
describe('routing evaluation corpus', () => {
  it('meets the routing pass bar', async () => {
    const outcomes = await runRouteEval();
    const updates = outcomes.filter((o) => o.case.expect !== null);
    const fresh = outcomes.filter((o) => o.case.expect === null);
    const updateRate = updates.filter((o) => o.pass).length / updates.length;
    const freshRate = fresh.filter((o) => o.pass).length / fresh.length;
    const misrouted = updates
      .filter((o) => o.suggestion.candidates[0]?.page_path !== o.case.expect)
      .map((o) => o.case.id);
    expect(updateRate, `misrouted: ${misrouted.join(', ')}`).toBeGreaterThanOrEqual(0.8);
    expect(freshRate).toBeGreaterThanOrEqual(0.75);
    // A new topic must never be sent straight into an existing page.
    expect(fresh.filter((o) => o.suggestion.recommended_action === 'update_existing')).toEqual([]);
  }, 60_000);
});
