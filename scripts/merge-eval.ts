/**
 * Runs the merge-step evaluation corpus against Distral's reconciler and, for
 * comparison, against plain `git merge-file` (line-level diff3, what a Git-only
 * memory tool gets for free).
 *
 *   npm run build && npm run eval:merge            # print the report
 *   npm run eval:merge -- --out docs/merge-eval.md # also write it to a file
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReconciliationResult } from '@distral/shared';
import { reconcileMarkdownThreeWay } from '../packages/core/src/reconciler.js';
import { MERGE_CASES } from '../packages/core/test/merge-eval/cases.js';
import { formatSummary, scoreCase, summarize } from '../packages/core/test/merge-eval/score.js';

function runDistral(c: (typeof MERGE_CASES)[number]): ReconciliationResult {
  return reconcileMarkdownThreeWay({
    baseBody: c.base,
    currentBody: c.current,
    incomingBody: c.incoming,
    filePath: `wiki/eval/${c.id}.md`,
    baseRevision: 'base0000000',
    currentRevision: 'curr0000000',
  });
}

function runGitMergeFile(c: (typeof MERGE_CASES)[number]): ReconciliationResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-merge-eval-'));
  try {
    const cur = path.join(dir, 'current.md');
    const base = path.join(dir, 'base.md');
    const inc = path.join(dir, 'incoming.md');
    fs.writeFileSync(cur, c.current);
    fs.writeFileSync(base, c.base);
    fs.writeFileSync(inc, c.incoming);
    let conflicted = false;
    try {
      execFileSync('git', ['merge-file', '-p', cur, base, inc], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      conflicted = true;
    }
    let merged = '';
    try {
      merged = execFileSync('git', ['merge-file', '-p', cur, base, inc], {
        stdio: ['ignore', 'pipe', 'pipe'],
      }).toString();
    } catch (err) {
      merged = String((err as { stdout?: Buffer }).stdout ?? '');
    }
    return {
      status: conflicted ? 'conflicts_detected' : 'clean_merge',
      base_revision: 'base',
      current_revision: 'curr',
      proposed_markdown: merged,
      unified_diff: '',
      conflicts: conflicted
        ? [
            {
              section_heading: 'file',
              reason: 'overlapping_section_edit',
              base_content: '',
              current_content: '',
              incoming_content: '',
            },
          ]
        : [],
      provider_metadata: { mode: 'deterministic', provider: 'none', data_flow_disclosure: 'local' },
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const distral = summarize(MERGE_CASES.map((c) => scoreCase(c, runDistral(c))));
const git = summarize(MERGE_CASES.map((c) => scoreCase(c, runGitMergeFile(c))));

const report = [
  '# Merge-step evaluation',
  '',
  `Corpus: ${MERGE_CASES.length} three-way merges (packages/core/test/merge-eval/cases.ts).`,
  '',
  formatSummary('Distral reconciler', distral),
  '',
  formatSummary('Baseline: git merge-file', git),
  '',
  '## Failure details (Distral)',
  '',
  ...distral.scores
    .filter((s) => s.details.length > 0)
    .map((s) => `- ${s.id}: ${s.details.join('; ')}`),
  '',
].join('\n');

const outIdx = process.argv.indexOf('--out');
if (outIdx !== -1 && process.argv[outIdx + 1]) {
  fs.writeFileSync(process.argv[outIdx + 1]!, report);
}
process.stdout.write(report);
