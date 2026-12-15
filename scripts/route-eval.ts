/**
 * Routing evaluation: does suggest_route send each note to the page a person
 * would pick, and propose a new page when nothing fits?
 *
 *   npm run eval:route                              # print the report
 *   npm run eval:route -- --out docs/route-eval.md  # also write it to a file
 */
import fs from 'node:fs';
import { runRouteEval } from '../packages/core/test/route-eval/run.js';

const outcomes = await runRouteEval();
const existing = outcomes.filter((o) => o.case.expect !== null);
const fresh = outcomes.filter((o) => o.case.expect === null);
const pct = (n: number, d: number) => `${Math.round((100 * n) / d)}%`;
const lines = [
  '# Routing evaluation',
  '',
  `Right page for updates: ${existing.filter((o) => o.pass).length}/${existing.length} (${pct(existing.filter((o) => o.pass).length, existing.length)})`,
  `New page proposed for new topics: ${fresh.filter((o) => o.pass).length}/${fresh.length} (${fresh.filter((o) => o.soft).length} more offered for review)`,
  `Overall: ${outcomes.filter((o) => o.pass).length}/${outcomes.length} (${pct(outcomes.filter((o) => o.pass).length, outcomes.length)})`,
  '',
  '| Case | Topic | Expected | Action | Top candidate (score) | Result |',
  '| --- | --- | --- | --- | --- | --- |',
  ...outcomes.map((o) => {
    const top = o.suggestion.candidates[0];
    return `| ${o.case.id} | ${o.case.topic} | ${o.case.expect ?? 'new page'} | ${o.suggestion.recommended_action} | ${top ? `${top.page_path} (${top.score})` : '-'} | ${o.pass ? 'pass' : o.soft ? 'review' : 'FAIL'} |`;
  }),
];
const report = `${lines.join('\n')}\n`;
const outIdx = process.argv.indexOf('--out');
if (outIdx !== -1 && process.argv[outIdx + 1]) fs.writeFileSync(process.argv[outIdx + 1]!, report);
console.log(report);
