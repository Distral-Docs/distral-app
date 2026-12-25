/**
 * Runs a company's work through a throwaway Distral server and reports what broke.
 *   npm run simulate                      everything
 *   npm run simulate -- --only chats,graph
 *   npm run simulate -- --no-browser --seed 7 --report /tmp/simulation.md
 * See docs/simulation.md.
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { Checks, type ScenarioResult } from './lib/checks.js';
import { checkInvariants } from './lib/invariants.js';
import { renderReport } from './lib/report.js';
import { closeWorld, createWorld, type Scenario } from './lib/world.js';
import { connect } from './scenarios/01-connect.js';
import { chatsBecomeAWiki } from './scenarios/02-chats-become-a-wiki.js';
import { knowledgeGraph } from './scenarios/03-knowledge-graph.js';
import { workingTogether } from './scenarios/04-working-together.js';
import { reorganise } from './scenarios/05-reorganise.js';
import { discussion } from './scenarios/06-discussion.js';
import { permissions } from './scenarios/07-permissions.js';
import { factsAndConflicts } from './scenarios/08-facts-and-conflicts.js';
import { importAndExport } from './scenarios/09-import-and-export.js';
import { integrations } from './scenarios/10-integrations.js';
import { webApp } from './scenarios/11-web-app.js';
import { busyMonth } from './scenarios/12-busy-month.js';
import { crash } from './scenarios/13-crash.js';

const SCENARIOS: Scenario[] = [
  connect,
  chatsBecomeAWiki,
  knowledgeGraph,
  workingTogether,
  reorganise,
  discussion,
  permissions,
  factsAndConflicts,
  importAndExport,
  integrations,
  webApp,
  busyMonth,
  crash,
];

const { values: options } = parseArgs({
  options: {
    only: { type: 'string' },
    'no-browser': { type: 'boolean', default: false },
    seed: { type: 'string', default: '1' },
    report: { type: 'string' },
    'keep-data': { type: 'boolean', default: false },
  },
});

const only = options.only?.split(',').map((id) => id.trim());
const unknown = only?.filter((id) => !SCENARIOS.some((s) => s.id === id)) ?? [];
if (unknown.length > 0) {
  console.error(`No scenario called ${unknown.join(', ')}. There are: ${SCENARIOS.map((s) => s.id).join(', ')}`);
  process.exit(2);
}
const chosen = SCENARIOS.filter((s) => (!only || only.includes(s.id)) && !(s.browser && options['no-browser']));

const seed = Number(options.seed);
const world = await createWorld(seed);
const results: ScenarioResult[] = [];
try {
  for (const scenario of chosen) {
    const check = new Checks();
    const started = Date.now();
    let stopped: string | undefined;
    try {
      await scenario.run(world, check);
    } catch (err) {
      stopped = err instanceof Error ? (err.stack ?? err.message) : String(err);
    }
    await checkInvariants(world, check, 'Afterwards').catch((err: Error) => {
      stopped ??= `Could not check the wiki afterwards: ${err.stack}`;
    });
    const result: ScenarioResult = { id: scenario.id, title: scenario.title, ms: Date.now() - started, checks: check.results, stopped };
    results.push(result);
    const failed = result.checks.filter((c) => !c.ok);
    console.log(`${failed.length || stopped ? '✗' : '✓'} ${scenario.title} (${result.checks.length - failed.length}/${result.checks.length}, ${(result.ms / 1000).toFixed(1)}s)`);
    for (const c of failed) console.log(`    ✗ ${c.claim}${c.detail ? `\n      ${c.detail}` : ''}`);
    if (stopped) console.log(`    ✗ The scenario stopped early: ${stopped}`);
  }
} finally {
  await closeWorld(world, options['keep-data']);
  if (options['keep-data']) console.log(`Data kept in ${world.server.dataDir}`);
}

const report = renderReport(results, seed);
if (options.report) fs.writeFileSync(options.report, report);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
const broken = results.filter((r) => r.stopped || r.checks.some((c) => !c.ok));
console.log(broken.length === 0 ? '\nEverything held.' : `\n${broken.length} of ${results.length} scenarios found problems.`);
process.exit(broken.length === 0 ? 0 : 1);
