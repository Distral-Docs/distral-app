#!/usr/bin/env node
/**
 * Scores the Action's rewrites on the cases in cases.mjs.
 *
 *   node actions/sync-docs/eval/run.mjs                    replays recorded answers (no model, no key)
 *   node actions/sync-docs/eval/run.mjs --live             asks the model set in INPUT_MODEL_PROVIDER,
 *                                                          INPUT_MODEL and INPUT_MODEL_API_KEY
 *   node actions/sync-docs/eval/run.mjs --live --record    and keeps its answers for replay
 *   node actions/sync-docs/eval/run.mjs --by-hand <dir>    writes each question to a file and goes on
 *                                                          once its .answer.json is there
 *   node actions/sync-docs/eval/run.mjs --baseline note    scores what mode "propose" does: append a note
 *   node actions/sync-docs/eval/run.mjs --baseline nothing scores leaving every page alone
 *   --seeded   feeds in wrong edits instead, and counts how many are caught
 *   --only id,id   --show   --json <file>
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createModel, readModelConfig } from '../lib/model.mjs';
import { CASES } from './cases.mjs';
import { runCase, runSeeded, scoreCase } from './harness.mjs';
import { SEEDED } from './seeded.mjs';

const RECORDINGS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'recordings');
const KINDS = ['missed_update', 'wrong_claim', 'needless_edit', 'lock_broken', 'not_flagged', 'error'];

export const fingerprint = (question) => createHash('sha256').update(`${question.system}\n${question.user}`).digest('hex').slice(0, 16);

/** What the page looks like without a rewrite, to see what the score is worth. */
export function baselineResult(kind, item) {
  if (kind === 'nothing') return { outcome: 'no_change', open: [] };
  const note = `> [!NOTE] Code updated in queuebird/app\n> Changed files: ${Object.keys(item.after).join(', ')}. Review and replace this note with any updated behavior, then approve.`;
  return { outcome: 'update', markdown: `${item.page.markdown.trimEnd()}\n\n${note}\n`, open: [] };
}

export class WaitingForAnswer extends Error {}

/** Answers from a file, in the order they were given. */
export function replayModel(recording) {
  let next = 0;
  const model = {
    label: recording.model,
    usage: { calls: 0, input_tokens: 0, output_tokens: 0 },
    stale: false,
    async ask(question) {
      const item = recording.answers[next];
      next += 1;
      if (!item) throw new Error('the recording has no answer for this question; record the case again');
      if (item.question !== fingerprint(question)) model.stale = true;
      return structuredClone(item.answer);
    },
  };
  return model;
}

function byHandModel(dir, id) {
  let n = 0;
  return {
    label: 'by hand',
    async ask(question) {
      n += 1;
      const file = path.join(dir, `${id}.${n}`);
      const asked = `${question.system}\n\n${'='.repeat(20)}\n\n${question.user}\n`;
      const answered = fs.existsSync(`${file}.answer.json`) && fs.readFileSync(`${file}.txt`, 'utf8') === asked;
      if (answered) return JSON.parse(fs.readFileSync(`${file}.answer.json`, 'utf8'));
      fs.writeFileSync(`${file}.txt`, asked);
      fs.rmSync(`${file}.answer.json`, { force: true });
      throw new WaitingForAnswer(`${file}.txt`);
    },
  };
}

const recordingPath = (id) => path.join(RECORDINGS, `${id}.json`);
export const readRecording = (id) => JSON.parse(fs.readFileSync(recordingPath(id), 'utf8'));

function recording(model, label) {
  const answers = [];
  return {
    label,
    answers,
    async ask(question) {
      const answer = await model.ask(question);
      answers.push({ question: fingerprint(question), answer: structuredClone(answer) });
      return answer;
    },
  };
}

async function main(argv) {
  const flag = (name) => argv.includes(name);
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const only = value('--only')?.split(',');
  const seeded = flag('--seeded');
  const cases = (seeded ? SEEDED.map((s) => ({ ...s, title: '', recording: `seeded-${s.id}` })) : CASES).filter((c) => !only || only.includes(c.id));
  const caseOf = (seed) => CASES.find((c) => c.id === seed.case);
  const dir = value('--by-hand');
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const live = flag('--live') ? createModel(readModelConfig(process.env)) : null;
  const label = value('--label') ?? live?.label;

  const baseline = value('--baseline');
  if (baseline && !['note', 'nothing'].includes(baseline)) throw new Error('--baseline is note or nothing');

  const rows = [];
  let waiting = 0;
  let stale = 0;
  const queue = [...cases];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if (baseline) {
        const result = baselineResult(baseline, item);
        rows.push({ id: item.id, title: item.title, outcome: result.outcome, problems: scoreCase(item, result), calls: 0, result });
        continue;
      }
      const name = item.recording ?? item.id;
      const saved = () => (seeded && !fs.existsSync(recordingPath(name)) ? { model: '', answers: [] } : readRecording(name));
      const source = live ?? (dir ? byHandModel(dir, name) : replayModel(saved()));
      const model = recording(source, label);
      try {
        const result = seeded ? await runSeeded(item, caseOf(item), model) : await runCase(item, model);
        const problems = seeded ? (result.caught ? [] : [{ kind: 'wrong_claim', detail: `got through: ${item.replace}` }]) : scoreCase(item, result);
        rows.push({ id: item.id, title: seeded ? result.reason : item.title, outcome: seeded ? `caught by ${result.caught ?? 'nobody'}` : result.outcome, problems, calls: model.answers.length, result });
        if (flag('--record') && model.answers.length > 0) {
          fs.mkdirSync(RECORDINGS, { recursive: true });
          fs.writeFileSync(recordingPath(name), `${JSON.stringify({ model: label ?? 'unnamed', answers: model.answers }, null, 1)}\n`);
        }
      } catch (err) {
        if (err instanceof WaitingForAnswer) {
          waiting += 1;
          process.stdout.write(`waiting: ${err.message}\n`);
          continue;
        }
        rows.push({ id: item.id, title: item.title, outcome: 'error', problems: [{ kind: 'error', detail: err.message }], calls: model.answers.length });
      }
      if (source.stale) stale += 1;
    }
  };
  await Promise.all(Array.from({ length: live ? 4 : 8 }, worker));
  rows.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id));

  const passed = rows.filter((r) => r.problems.length === 0).length;
  const out = [`# Rewrite evaluation`, '', `${passed}/${rows.length} cases pass${waiting ? `, ${waiting} waiting for an answer` : ''}.`, '', '| Failure | Cases |', '| --- | --- |'];
  for (const kind of KINDS) out.push(`| ${kind} | ${rows.filter((r) => r.problems.some((p) => p.kind === kind)).length} |`);
  out.push('', '| Case | Outcome | Requests | Result |', '| --- | --- | --- | --- |');
  for (const r of rows) {
    out.push(`| ${r.id} ${r.title} | ${r.outcome} | ${r.calls} | ${r.problems.length === 0 ? 'pass' : r.problems.map((p) => `${p.kind}: ${p.detail.replace(/[\\|]/g, '\\$&')}`).join('; ')} |`);
  }
  if (stale > 0) out.push('', `${stale} recordings were made with an older version of the questions. Run --live --record to renew them.`);
  if (live) out.push('', `Model: ${live.label}. ${live.usage.calls} requests, ${live.usage.input_tokens} tokens in, ${live.usage.output_tokens} out.`);
  process.stdout.write(`${out.join('\n')}\n`);
  if (flag('--show')) {
    for (const r of rows) {
      process.stdout.write(`\n=== ${r.id}: ${r.result?.summary ?? ''}\n${r.result?.markdown ?? '(unchanged)'}\n${(r.result?.open ?? []).map((o) => `? ${o.passage} :: ${o.reason}`).join('\n')}\n`);
    }
  }
  if (value('--json')) fs.writeFileSync(value('--json'), JSON.stringify(rows, null, 2));
  if (waiting === 0 && passed < rows.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main(process.argv.slice(2));
