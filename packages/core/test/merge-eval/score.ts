import type { ReconciliationResult } from '@distral/shared';
import type { MergeCase } from './cases.js';

/**
 * Scores one reconciliation result against the case's expectations and against
 * merge invariants that must hold for every case:
 *
 * - silent_loss:    a line either agent added is missing from the result.
 * - revived_delete: a line one agent deliberately removed (and the other left alone)
 *                   comes back in a clean result.
 * - lock_broken:    a human:lock block in the committed page is altered in a clean result.
 * - markers_in_clean: conflict markers leaked into a result reported as clean.
 * - false_conflict: a case a reviewer would merge without asking was reported as a conflict.
 * - missed_conflict: a genuine disagreement was merged silently.
 * - wrong_result:   a mustContain / mustNotContain expectation failed.
 */
export type MergeFailure =
  | 'silent_loss'
  | 'revived_delete'
  | 'lock_broken'
  | 'markers_in_clean'
  | 'false_conflict'
  | 'missed_conflict'
  | 'wrong_reason'
  | 'wrong_result';

export interface CaseScore {
  id: string;
  title: string;
  expect: MergeCase['expect'];
  got: 'clean' | 'conflict';
  failures: MergeFailure[];
  details: string[];
}

const LOCK_RE = /<!--\s*human:lock\s*-->[\s\S]*?<!--\s*\/human:lock\s*-->/g;

export function normalizeLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
}

function lcsMatchedFlags(a: string[], b: string[]): { aMatched: boolean[]; bMatched: boolean[] } {
  const m = a.length;
  const n = b.length;
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const aMatched = new Array<boolean>(m).fill(false);
  const bMatched = new Array<boolean>(n).fill(false);
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      aMatched[i] = true;
      bMatched[j] = true;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return { aMatched, bMatched };
}

/** Lines present in `side` but not matched to `base`. */
function addedLines(base: string[], side: string[]): string[] {
  const { bMatched } = lcsMatchedFlags(base, side);
  return side.filter((_, idx) => !bMatched[idx]);
}

/** Lines present in `base` but not matched to `side`. */
function deletedLines(base: string[], side: string[]): string[] {
  const { aMatched } = lcsMatchedFlags(base, side);
  return base.filter((_, idx) => !aMatched[idx]);
}

function countOf(lines: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const l of lines) map.set(l, (map.get(l) ?? 0) + 1);
  return map;
}

export function scoreCase(c: MergeCase, result: ReconciliationResult): CaseScore {
  const failures = new Set<MergeFailure>();
  const details: string[] = [];
  const got: 'clean' | 'conflict' = result.status === 'clean_merge' ? 'clean' : 'conflict';

  const base = normalizeLines(c.base);
  const current = normalizeLines(c.current);
  const incoming = normalizeLines(c.incoming);
  const merged = normalizeLines(result.proposed_markdown);
  // In a conflict, lines handed back in the conflict hunks also count as preserved:
  // the agent or reviewer receives them and decides. In a clean merge only the page counts.
  const available =
    got === 'conflict'
      ? [
          ...merged,
          ...result.conflicts.flatMap((h) => [
            ...normalizeLines(h.current_content),
            ...normalizeLines(h.incoming_content),
          ]),
        ]
      : merged;
  const mergedCounts = countOf(merged);
  const availableCounts = countOf(available);

  // 1. No silent loss: every line either side added must survive (clean or conflict).
  for (const [label, side] of [
    ['current', current],
    ['incoming', incoming],
  ] as const) {
    const need = countOf(addedLines(base, side));
    for (const [line, count] of need) {
      if ((availableCounts.get(line) ?? 0) < count) {
        failures.add('silent_loss');
        details.push(`lost ${label} line: ${JSON.stringify(line)}`);
      }
    }
  }

  if (got === 'clean') {
    // 2. Deletions made by exactly one side must stay deleted.
    const currentDeleted = countOf(deletedLines(base, current));
    const incomingDeleted = countOf(deletedLines(base, incoming));
    const baseCounts = countOf(base);
    for (const [line, delCount] of [...currentDeleted, ...incomingDeleted]) {
      const keptByBoth =
        (countOf(current).get(line) ?? 0) + (countOf(incoming).get(line) ?? 0);
      if (keptByBoth > 0) continue; // the line legitimately exists elsewhere
      const expectedMax = Math.max(0, (baseCounts.get(line) ?? 0) - delCount);
      if ((mergedCounts.get(line) ?? 0) > expectedMax) {
        failures.add('revived_delete');
        details.push(`revived deleted line: ${JSON.stringify(line)}`);
      }
    }

    // 3. Locks in the committed page must survive byte-for-byte.
    const normalizedMerged = result.proposed_markdown.replace(/\r\n?/g, '\n');
    for (const lock of c.current.replace(/\r\n?/g, '\n').match(LOCK_RE) ?? []) {
      if (!normalizedMerged.includes(lock)) {
        failures.add('lock_broken');
        details.push('human:lock block changed in a clean merge');
      }
    }

    // 4. No conflict markers in a clean result.
    if (/^(<<<<<<<|=======|>>>>>>>)/m.test(normalizedMerged)) {
      failures.add('markers_in_clean');
    }
  }

  // 5. Expectation match.
  if (c.expect === 'clean' && got === 'conflict') {
    failures.add('false_conflict');
    details.push(
      `reported conflicts: ${result.conflicts.map((h) => `${h.reason}@${h.section_heading}`).join(', ')}`,
    );
  }
  if (c.expect === 'conflict' && got === 'clean') {
    failures.add('missed_conflict');
  }
  if (c.expect === 'conflict' && got === 'conflict' && c.expectReason) {
    if (!result.conflicts.some((h) => h.reason === c.expectReason)) {
      failures.add('wrong_reason');
      details.push(`expected reason ${c.expectReason}`);
    }
  }

  if (got === 'clean') {
    const text = result.proposed_markdown.replace(/\r\n?/g, '\n');
    for (const s of c.mustContain ?? []) {
      if (!text.includes(s)) {
        failures.add('wrong_result');
        details.push(`missing expected text: ${JSON.stringify(s)}`);
      }
    }
    for (const s of c.mustNotContain ?? []) {
      if (text.includes(s)) {
        failures.add('wrong_result');
        details.push(`unexpected text present: ${JSON.stringify(s)}`);
      }
    }
  }

  return { id: c.id, title: c.title, expect: c.expect, got, failures: [...failures], details };
}

export interface EvalSummary {
  total: number;
  passed: number;
  byFailure: Record<MergeFailure, number>;
  scores: CaseScore[];
}

export function summarize(scores: CaseScore[]): EvalSummary {
  const byFailure: Record<MergeFailure, number> = {
    silent_loss: 0,
    revived_delete: 0,
    lock_broken: 0,
    markers_in_clean: 0,
    false_conflict: 0,
    missed_conflict: 0,
    wrong_reason: 0,
    wrong_result: 0,
  };
  for (const s of scores) for (const f of s.failures) byFailure[f]++;
  return {
    total: scores.length,
    passed: scores.filter((s) => s.failures.length === 0).length,
    byFailure,
    scores,
  };
}

export function formatSummary(label: string, summary: EvalSummary): string {
  const lines = [
    `## ${label}: ${summary.passed}/${summary.total} cases pass`,
    '',
    '| Failure | Cases |',
    '| --- | --- |',
    ...Object.entries(summary.byFailure).map(([k, v]) => `| ${k} | ${v} |`),
    '',
    '| Case | Expected | Got | Failures |',
    '| --- | --- | --- | --- |',
    ...summary.scores.map(
      (s) => `| ${s.id} ${s.title} | ${s.expect} | ${s.got} | ${s.failures.join(', ') || 'pass'} |`,
    ),
  ];
  return lines.join('\n');
}
