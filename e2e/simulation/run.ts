/**
 * Runs two companies' work through throwaway Distral servers and reports what broke.
 *   npm run simulate                      everything
 *   npm run simulate -- --only chats,graph
 *   npm run simulate -- --company queuebird --snapshots /tmp/queuebird
 *   npm run simulate -- --no-browser --seed 7 --report /tmp/simulation.md
 * See docs/simulation.md.
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { Checks, type ScenarioResult } from './lib/checks.js';
import { checkInvariants } from './lib/invariants.js';
import { renderReport, type CompanyResult } from './lib/report.js';
import { saveSnapshot } from './lib/snapshot.js';
import type { Company, Office } from './lib/office.js';
import { queuebird } from './queuebird/company.js';
import { closeWorld, createWorld, type World } from './lib/world.js';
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

const harborlight: Company<World> = {
  name: 'Harborlight',
  open: createWorld,
  close: closeWorld,
  scenarios: [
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
  ],
};

const { values: options } = parseArgs({
  options: {
    only: { type: 'string' },
    company: { type: 'string' },
    'no-browser': { type: 'boolean', default: false },
    seed: { type: 'string', default: '1' },
    report: { type: 'string' },
    snapshots: { type: 'string' },
    'keep-data': { type: 'boolean', default: false },
  },
});

function stop(message: string): never {
  console.error(message);
  process.exit(2);
}

const only = options.only?.split(',').map((id) => id.trim());
const names = [harborlight.name, queuebird.name];
if (options.company && !names.some((n) => n.toLowerCase() === options.company!.toLowerCase())) {
  stop(`No company called ${options.company}. There are: ${names.join(', ')}`);
}
const ids = [...harborlight.scenarios, ...queuebird.scenarios].map((s) => s.id);
const unknown = only?.filter((id) => !ids.includes(id)) ?? [];
if (unknown.length > 0) stop(`No scenario called ${unknown.join(', ')}. There are: ${ids.join(', ')}`);

const seed = Number(options.seed);

async function simulate<W extends Office>(company: Company<W>): Promise<CompanyResult | null> {
  if (options.company && options.company.toLowerCase() !== company.name.toLowerCase()) return null;
  const last = company.scenarios.findLastIndex((s) => !only || only.includes(s.id));
  const chosen = company.scenarios.filter(
    (s, i) => (!only || only.includes(s.id) || (company.continuous && i < last)) && !(s.browser && options['no-browser']),
  );
  if (chosen.length === 0) return null;

  console.log(`\n${company.name}`);
  const world = await company.open(seed);
  const results: ScenarioResult[] = [];
  let notes = '';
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
      if (options.snapshots) await saveSnapshot(world, options.snapshots, `${results.length}-${scenario.id}`);
    }
    notes = company.notes?.(world) ?? '';
    if (notes) console.log(`\n${notes}`);
  } finally {
    await company.close(world, options['keep-data']);
    if (options['keep-data']) console.log(`Data kept in ${world.server.dataDir}`);
  }
  return { company: company.name, results, notes };
}

const done = [await simulate(harborlight), await simulate(queuebird)].filter((r) => r !== null);

const report = renderReport(done, seed);
if (options.report) fs.writeFileSync(options.report, report);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
const results = done.flatMap((d) => d.results);
const broken = results.filter((r) => r.stopped || r.checks.some((c) => !c.ok));
console.log(broken.length === 0 ? '\nEverything held.' : `\n${broken.length} of ${results.length} scenarios found problems.`);
process.exit(broken.length === 0 ? 0 : 1);
