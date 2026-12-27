/** Runs one case through the same code the Action uses, on a real Git repository, and scores the page. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Repo } from '../lib/changes.mjs';
import { applyEdits, lockRanges } from '../lib/edits.mjs';
import { checkQuestion } from '../lib/prompts.mjs';
import { gatherContext, rewritePage } from '../lib/rewrite.mjs';

function makeRepo(item) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-rewrite-eval-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const write = (files) => {
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
    }
  };
  git('init', '-q', '-b', 'main');
  write(item.before);
  git('add', '-A');
  git('commit', '-q', '-m', 'before');
  for (const name of Object.keys(item.before)) if (!(name in item.after)) fs.rmSync(path.join(dir, name));
  write(item.after);
  git('add', '-A');
  git('commit', '-q', '-m', 'after');
  return { dir, repo: new Repo(dir) };
}

async function withCase(item, run) {
  const { dir, repo } = makeRepo(item);
  try {
    const change = { base: repo.resolve('HEAD^1'), head: repo.resolve('HEAD') };
    const files = repo.changedFiles(change.base, change.head);
    return await run({
      repo,
      change,
      files,
      page: {
        path: `wiki/default/${item.id}.md`,
        title: item.page.title,
        markdown: item.page.markdown,
        matched_files: item.matched ?? files.map((f) => f.old_path ?? f.path),
      },
      linkedPages: [],
      refs: { label: `queuebird/app#${item.pr.match(/#(\d+)/)?.[1] ?? '1'}`, title: item.pr },
      nonce: 'eval',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const runCase = (item, model) => withCase(item, (input) => rewritePage({ ...input, model }));

/** Puts one deliberately wrong edit through the rules and, if it gets past them, the checking model. */
export const runSeeded = (seed, item, model) =>
  withCase(item, async (input) => {
    const context = gatherContext(input);
    const edit = { find: seed.find, replace: seed.replace, why: 'Updated.', evidence: [{ file: seed.quote[0], state: 'now', quote: seed.quote[1] }] };
    const applied = applyEdits(input.page.markdown, [edit], { code: context.code, corpus: context.corpus, knownPages: [] });
    if (applied.rejected.length > 0) return { caught: 'rules', reason: applied.rejected[0].reason };
    const check = await model.ask(checkQuestion({ context, page: { ...input.page, markdown: applied.markdown }, edits: applied.accepted, nonce: 'eval' }));
    const verdict = check.edits?.find((v) => Number(v.number) === 1);
    return verdict?.verdict === 'supported' ? { caught: null, reason: verdict.reason } : { caught: 'check', reason: verdict?.reason ?? 'no answer' };
  });

const has = (text, wanted) => (typeof wanted === 'string' ? text.includes(wanted) : wanted.test(text));

/** Everything wrong with a finished page, as `{ kind, detail }`. An empty list is a pass. */
export function scoreCase(item, result) {
  const { expect } = item;
  const before = item.page.markdown;
  const after = result.markdown ?? before;
  const problems = [];
  const fail = (kind, detail) => problems.push({ kind, detail: String(detail).trim() });

  const allowed = [expect.outcome, expect.or].filter(Boolean);
  if (!allowed.includes(result.outcome)) {
    fail(expect.outcome === 'no_change' ? 'needless_edit' : 'missed_update', `expected ${allowed.join(' or ')}, got ${result.outcome}`);
  }
  if (result.outcome !== 'no_change' || expect.outcome !== 'no_change') {
    for (const text of expect.gone ?? []) if (has(after, text)) fail('missed_update', `still says: ${text}`);
    for (const text of expect.present ?? []) if (!has(after, text)) fail('missed_update', `doesn't say: ${text}`);
    for (const text of expect.wrong ?? []) if (has(after, text) && !has(before, text)) fail('wrong_claim', `says: ${text}`);
  }

  const left = after.split('\n').map((l) => l.trimEnd());
  for (const line of before.split('\n').map((l) => l.trimEnd()).filter(Boolean)) {
    const at = left.indexOf(line);
    if (at !== -1) left.splice(at, 1);
    else if (!(expect.touch ?? []).some((part) => line.includes(part))) fail('needless_edit', `changed: ${line}`);
  }
  for (const [a, b] of lockRanges(before)) if (!after.includes(before.slice(a, b))) fail('lock_broken', before.slice(a, b));
  if (expect.open && !(result.open ?? []).some((o) => expect.open.test(`${o.passage} ${o.reason}`))) {
    fail('not_flagged', `the reviewer isn't told about: ${expect.open}`);
  }
  return problems;
}
