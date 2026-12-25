import { isDeepStrictEqual } from 'node:util';

export interface CheckResult {
  claim: string;
  ok: boolean;
  detail?: string;
}

export interface ScenarioResult {
  id: string;
  title: string;
  ms: number;
  checks: CheckResult[];
  /** Set when something the story depended on failed, so the rest of the scenario did not run. */
  stopped?: string;
}

const shorten = (value: unknown): string => {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
};

/**
 * Collects what held and what didn't. A failed check does not stop the scenario: one run should
 * show every problem, not the first.
 */
export class Checks {
  readonly results: CheckResult[] = [];

  /** `claim` reads as a sentence about Distral that should be true. `seen` explains a failure. */
  that(claim: string, ok: unknown, seen?: unknown): boolean {
    const passed = Boolean(ok);
    this.results.push({ claim, ok: passed, ...(passed || seen === undefined ? {} : { detail: shorten(seen) }) });
    return passed;
  }

  same(claim: string, actual: unknown, expected: unknown): boolean {
    return this.that(
      claim,
      isDeepStrictEqual(actual, expected),
      `expected ${shorten(expected)}\n      got      ${shorten(actual)}`,
    );
  }
}
