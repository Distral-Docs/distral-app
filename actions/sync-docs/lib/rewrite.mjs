/**
 * Writes the full update of one page for one code change: gather, draft, check, fix, check again.
 * Talks to Git through `repo` and to a model through `model.ask`; it never writes anywhere.
 */
import path from 'node:path';
import { applyEdits, buildCorpus, checkEvidence, codeNames, findQuote, lockRanges } from './edits.mjs';
import { isNoiseFile, isSecretFile, isTestFile, redactSecrets } from './changes.mjs';
import { checkQuestion, draftQuestion, fixQuestion, materialBlock } from './prompts.mjs';

export const DEFAULT_MAX_CHARS = 120_000;
const WHOLE_FILE_LINES = 400;
const LINES_AROUND_CHANGE = 40;
const DIFF_LIMIT = 40_000;

function hunkRanges(diff) {
  return [...diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => [Number(m[1]), Number(m[1]) + Number(m[2] ?? 1)]);
}

/** The whole file when it is short, otherwise the parts around the change. */
function showFile(text, diff) {
  const lines = text.split('\n');
  if (lines.length <= WHOLE_FILE_LINES) return text;
  const wanted = new Set();
  for (const [from, to] of hunkRanges(diff)) {
    for (let n = Math.max(1, from - LINES_AROUND_CHANGE); n <= Math.min(lines.length, to + LINES_AROUND_CHANGE); n += 1) wanted.add(n);
  }
  const out = [];
  let skippedFrom = 0;
  for (let n = 1; n <= lines.length + 1; n += 1) {
    if (n <= lines.length && !wanted.has(n)) {
      skippedFrom ||= n;
      continue;
    }
    if (skippedFrom) out.push(`[lines ${skippedFrom} to ${n - 1} not shown]`);
    skippedFrom = 0;
    if (n <= lines.length) out.push(lines[n - 1]);
  }
  return out.join('\n');
}

const changedLines = (diff, sign) =>
  diff
    .split('\n')
    .filter((line) => line[0] === sign && !line.startsWith(sign.repeat(3)))
    .map((line) => line.slice(1))
    .join('\n');

/** Changed files in the order this page needs them: matched ones, ones it mentions, the rest, then tests. */
function orderFiles(files, matched, markdown) {
  const score = (f) => {
    if (isTestFile(f.path)) return 3;
    if (matched.has(f.path) || matched.has(f.old_path)) return 0;
    const base = path.posix.basename(f.path);
    return markdown.includes(f.path) || markdown.includes(base) ? 1 : 2;
  };
  return files.map((f, i) => ({ f, i, s: score(f) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.f);
}

/**
 * Collects what the model needs to judge one page, within `maxChars`: the diff, the files as they
 * are now, other places that use the changed names, and the pages this one links to.
 */
export function gatherContext({ repo, change, files, page, linkedPages = [], refs = {}, maxChars = DEFAULT_MAX_CHARS, nonce }) {
  const matched = new Set(page.matched_files ?? []);
  const readable = files.filter((f) => !isNoiseFile(f.path) && !isSecretFile(f.path) && !(f.old_path && isSecretFile(f.old_path)));
  const ordered = orderFiles(readable, matched, page.markdown);
  const now = (file) => (isSecretFile(file) ? null : redact(repo.read(change.head, file)));
  const before = (file) => (isSecretFile(file) ? null : redact(repo.read(change.base, file)));
  const redact = (text) => (text === null ? null : redactSecrets(text));

  const blocks = [];
  const corpusTexts = [page.markdown];
  const omitted = [];
  let left = maxChars - page.markdown.length;
  const add = (kind, attributes, text, label) => {
    if (text.length + 200 > left) {
      if (label) omitted.push(label);
      return false;
    }
    left -= text.length + 200;
    blocks.push(materialBlock(nonce, kind, attributes, text));
    corpusTexts.push(text);
    return true;
  };

  const facts = [
    refs.label ? `Change: ${refs.label}` : '',
    refs.title ? `Title: ${redactSecrets(refs.title)}` : '',
    `Files changed:\n${files.slice(0, 200).map((f) => `${f.status} ${f.old_path ? `${f.old_path} -> ` : ''}${f.path}`).join('\n')}`,
  ];
  add('change', {}, facts.filter(Boolean).join('\n'));

  const diffs = new Map();
  let removed = '';
  let added = '';
  for (const file of ordered) {
    const diff = redactSecrets(repo.diff(change.base, change.head, file));
    diffs.set(file.path, diff);
    removed += `${changedLines(diff, '-')}\n`;
    added += `${changedLines(diff, '+')}\n`;
    if (diff.length > DIFF_LIMIT) omitted.push(`the change to ${file.path}`);
    else if (diff) add('diff', { file: file.path }, diff, `the change to ${file.path}`);
  }
  for (const file of ordered) {
    if (file.status === 'D') continue;
    const text = now(file.path);
    if (text === null || file.status === 'A') continue; // a new file is all in its diff
    const shown = showFile(text, diffs.get(file.path) ?? '');
    if (omitted.includes(`the change to ${file.path}`) && shown.length > DIFF_LIMIT) continue;
    add('file', { file: file.path, state: 'now' }, shown, `the rest of ${file.path}`);
  }

  // Names the page uses that this change touched: where else are they, and are any gone altogether?
  const names = [...codeNames(page.markdown)].filter((n) => /^[\w$./:-]{3,80}$/.test(n) && /[A-Za-z]/.test(n));
  const touched = names.filter((n) => removed.includes(n) || added.includes(n));
  const goneNames = [];
  const elsewhere = [];
  for (const name of touched.slice(0, 40)) {
    const hits = repo.grep(change.head, name);
    if (hits.length === 0 && removed.includes(name) && !added.includes(name)) goneNames.push(name);
    for (const hit of hits.filter((h) => !diffs.has(h.path)).slice(0, 5)) elsewhere.push(`${hit.path}: ${hit.text}`);
  }
  if (elsewhere.length > 0) {
    add('other-uses', {}, redactSecrets([...new Set(elsewhere)].slice(0, 40).join('\n')));
  }
  for (const linked of linkedPages) {
    add('linked-page', { title: linked.title, path: linked.path }, linked.markdown.slice(0, 6000));
  }

  return {
    material: blocks.join('\n\n'),
    omitted,
    // What the reviewer should know: code changes nobody read. Missing surroundings and tests matter less.
    unread: ordered.filter((f) => !isTestFile(f.path) && omitted.includes(`the change to ${f.path}`)).map((f) => f.path),
    goneNames,
    files: ordered,
    code: { now, before },
    corpus: buildCorpus([...corpusTexts, ...readable.map((f) => f.path)]),
    hasDiff: [...diffs].some(([file, diff]) => diff && !omitted.includes(`the change to ${file}`)),
  };
}

function locksKept(before, after) {
  let from = 0;
  for (const [a, b] of lockRanges(before)) {
    const at = after.indexOf(before.slice(a, b), from);
    if (at === -1) return false;
    from = at + (b - a);
  }
  return true;
}

const text = (value, max = 400) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * @returns a result with `outcome`: `update` (with `markdown`), `retire` (with `markdown`),
 *   `no_change`, or `unread` when none of the change could be read. `open` lists what a person still has to look at.
 */
export async function rewritePage({ repo, change, files, page, linkedPages, refs, model, maxChars, nonce }) {
  const context = gatherContext({ repo, change, files, page, linkedPages, refs, maxChars, nonce });
  if (!context.hasDiff) return { outcome: 'unread', unread: context.unread, edits: [], open: [] };
  const knownPages = (linkedPages ?? []).map((p) => p.path);
  const rules = { code: context.code, corpus: context.corpus, knownPages };
  const at = (markdown) => ({ ...page, markdown });

  const draft = await model.ask(draftQuestion({ context, page, nonce }));
  const open = [];
  const unsure = (answer) => {
    for (const item of Array.isArray(answer.unsure) ? answer.unsure : []) {
      if (text(item?.question)) open.push({ passage: text(item.passage), reason: text(item.question) });
    }
  };
  unsure(draft);

  if (draft.verdict === 'retire') {
    const evidence = (draft.edits ?? []).flatMap((e) => e?.evidence ?? []);
    const proof = evidence.map((e) => checkEvidence(e, context.code)).filter((e) => e?.state === 'removed');
    const matched = new Set(page.matched_files ?? []);
    const matchedGone = context.files.filter((f) => matched.has(f.path) || matched.has(f.old_path)).every((f) => f.status === 'D');
    if (matched.size > 0 && matchedGone) {
      return { outcome: 'retire', summary: text(draft.summary), markdown: retireNotice(page.markdown, refs), edits: [], open, evidence: proof, unread: context.unread };
    }
    // Code is left, so the page isn't finished yet. Whatever edits came with the answer are still judged below.
    open.push({ passage: '', reason: 'The change seems to remove what this page is about, but some of the code it tracks is still there. Should the page be retired?' });
  }

  // The edits stand or fall one by one. `kept` holds the ones on the page so far.
  let markdown = page.markdown;
  let kept = [];
  const judge = async (edits) => {
    const applied = applyEdits(markdown, edits, rules);
    if (applied.accepted.length === 0) return { problems: applied.rejected, missed: [], checked: false };
    const check = await model.ask(checkQuestion({ context, page: at(applied.markdown), edits: applied.accepted, nonce }));
    const verdicts = new Map((Array.isArray(check.edits) ? check.edits : []).map((v) => [Number(v?.number), v]));
    const good = [];
    const problems = [...applied.rejected];
    applied.accepted.forEach((edit, i) => {
      const verdict = verdicts.get(i + 1);
      if (verdict?.verdict === 'supported') good.push(edit);
      else problems.push({ edit, reason: text(verdict?.reason) || 'the checker did not confirm it' });
    });
    const final = applyEdits(markdown, good, rules);
    markdown = final.markdown;
    kept = [...kept, ...final.accepted];
    return { problems, missed: missedPassages(check, markdown), checked: true };
  };

  let { problems, missed } = await judge(draft.edits);
  if (kept.length === 0 && problems.length === 0 && context.goneNames.length > 0) {
    // "Nothing to change", yet the page uses names the code no longer has: get a second opinion.
    const check = await model.ask(checkQuestion({ context, page, edits: [], nonce }));
    missed = missedPassages(check, markdown);
  }

  if (problems.length > 0 || missed.length > 0) {
    const todo = [...problems, ...missed];
    const fix = await model.ask(fixQuestion({ context, page: at(markdown), problems: todo, nonce }));
    unsure(fix);
    const second = await judge(fix.edits);
    // Edits that failed twice, and passages nobody managed to fix, go to the reviewer.
    for (const p of second.problems) open.push({ passage: text(p.edit.find), reason: `A suggested change was left out because ${p.reason}` });
    // The second check read the whole page again, so what it lists replaces the first list.
    for (const m of second.checked ? second.missed : missed) {
      const already = open.some((o) => o.passage && (o.passage.includes(text(m.passage)) || text(m.passage).includes(o.passage)));
      if (!already && findQuote(markdown, m.passage)) open.push({ passage: text(m.passage), reason: m.reason });
    }
  }

  if (!locksKept(page.markdown, markdown)) throw new Error('a locked block would have changed');
  const names = codeNames(markdown);
  const stillNamed = context.goneNames.filter((n) => names.has(n));
  const base = { summary: text(draft.summary), edits: kept, open: dedupe(open), stillNamed, unread: context.unread };
  return markdown === page.markdown ? { ...base, outcome: 'no_change' } : { ...base, outcome: 'update', markdown };
}

function missedPassages(check, markdown) {
  return (Array.isArray(check.missed) ? check.missed : [])
    .filter((m) => text(m?.passage) && findQuote(markdown, m.passage))
    .map((m) => ({ passage: String(m.passage).trim(), reason: text(m.reason) }))
    .slice(0, 10);
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.passage}|${item.reason}`;
    return !seen.has(key) && seen.add(key);
  });
}

function retireNotice(markdown, refs = {}) {
  const notice = `> [!WARNING]\n> The code this page describes was removed${refs.label ? ` in ${refs.label}` : ''}.`;
  const h1 = markdown.match(/^# .+\n+/);
  return h1 ? `${h1[0]}${notice}\n\n${markdown.slice(h1[0].length)}` : `${notice}\n\n${markdown}`;
}
