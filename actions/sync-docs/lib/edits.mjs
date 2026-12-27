/**
 * Turns a model's suggested edits into a page, keeping only the ones that hold up.
 *
 * The model never writes the page. It names passages and their replacements, and this
 * file decides: the passage must be on the page exactly once, outside locked blocks, and
 * the replacement must quote code that is really there and use no name the code doesn't
 * have. Everything the model didn't name stays byte for byte as it was.
 */

const LOCK_OPEN = /<!--\s*(distral:lock|human:lock)\s*-->/g;

/** Offsets of locked blocks. Simpler than the server's parser, and never finds fewer locks. */
export function lockRanges(markdown) {
  const ranges = [];
  LOCK_OPEN.lastIndex = 0;
  for (let open = LOCK_OPEN.exec(markdown); open; open = LOCK_OPEN.exec(markdown)) {
    const close = new RegExp(`<!--\\s*/${open[1]}\\s*-->`, 'g');
    close.lastIndex = LOCK_OPEN.lastIndex;
    const end = close.exec(markdown);
    if (!end) continue;
    ranges.push([open.index, end.index + end[0].length]);
    LOCK_OPEN.lastIndex = end.index + end[0].length;
  }
  return ranges;
}

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The 1-based line where `quote` starts in `text`, ignoring differences in whitespace; 0 when absent. */
export function findQuote(text, quote) {
  const wanted = squash(quote);
  if (!text || !wanted) return 0;
  const lines = text.split('\n');
  let joined = '';
  const starts = [];
  lines.forEach((line, i) => {
    const s = squash(line);
    if (!s) return;
    if (joined) joined += ' ';
    starts.push([joined.length, i + 1]);
    joined += s;
  });
  const at = joined.indexOf(wanted);
  if (at === -1) return 0;
  let line = 1;
  for (const [offset, number] of starts) {
    if (offset > at) break;
    line = number;
  }
  return line;
}

const NAME_PATTERNS = [
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, // MAX_RETRIES
  /(?<![\w-])--[a-z][a-z0-9-]+/g, // --dry-run
  /\b[a-z][a-z0-9]*(?:[A-Z][A-Za-z0-9]*)+\b/g, // maxRetries
  /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, // max_retries
  /(?<![\w/.:-])(?:[\w.-]+\/)+[\w-]+\.[a-z]{1,5}\b/g, // src/queue.ts
];

const PRODUCT_NAMES = new Set(['macOS', 'iOS', 'iPadOS', 'iPhone', 'iPad', 'eBay', 'tvOS', 'watchOS']);

/** Names of things in code: inline code spans, and identifiers, flags and paths written in plain text. */
export function codeNames(markdown) {
  const names = new Set();
  const prose = markdown.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (block) => {
    for (const pattern of NAME_PATTERNS) for (const m of block.matchAll(pattern)) names.add(m[0]);
    return '\n';
  });
  const rest = prose.replace(/`([^`\n]+)`/g, (_, span) => {
    if (span.trim()) names.add(span.trim());
    return ' ';
  });
  const withoutLinks = rest.replace(/\bhttps?:\/\/[^\s)>\]]+/g, ' ').replace(/\[\[[^\]]*\]\]/g, ' ');
  for (const pattern of NAME_PATTERNS) {
    for (const m of withoutLinks.matchAll(pattern)) if (!PRODUCT_NAMES.has(m[0])) names.add(m[0]);
  }
  return names;
}

/** The part of `name` that `corpus` doesn't have, or null when all of it is there. */
function missingFrom(name, corpus) {
  if (corpus.text.includes(name)) return null;
  const words = name.match(/[A-Za-z_$][\w$]*/g) ?? [];
  const missing = words.filter((w) => w.length >= 3 && !corpus.words.has(w.toLowerCase()));
  return missing.length > 0 ? missing.join(', ') : null;
}

export function buildCorpus(texts) {
  const text = texts.filter(Boolean).join('\n');
  const words = new Set();
  for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const word = m[0].toLowerCase();
    words.add(word);
    if (word.includes('_')) for (const part of word.split('_')) if (part) words.add(part);
  }
  return { text, words };
}

const urls = (text) => (text.match(/\bhttps?:\/\/[^\s)>\]"'`]+/gi) ?? []).map((u) => u.replace(/[.,;:]+$/, ''));
const hostOf = (url) => (URL.canParse(url) ? new URL(url).host.toLowerCase() : url);
const wikilinks = (text) => [...text.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim());
const fences = (text) => (text.match(/^\s*(?:```|~~~)/gm) ?? []).length;
const count = (text, part) => text.split(part).length - 1;

/** Checks one piece of evidence: is the quote really in that file, or really gone from it? */
export function checkEvidence(evidence, code) {
  const file = String(evidence?.file ?? '').trim();
  const quote = String(evidence?.quote ?? '');
  if (squash(quote).length < 4) return null;
  const now = code.now(file);
  if (evidence?.state === 'removed') {
    const before = findQuote(code.before(file), quote);
    return before && !findQuote(now, quote) ? { file, quote: quote.trim(), state: 'removed', line: before } : null;
  }
  const line = findQuote(now, quote);
  return line ? { file, quote: quote.trim(), state: 'now', line } : null;
}

/** Why text a model wrote may not go on a page, or null. `before` is the text it replaces. */
export function unsafeText(replacement, before, corpus, knownPages) {
  const added = (list, old) => list.filter((item) => !old.includes(item));
  if (added(replacement.match(/<!--/g) ?? [], before.match(/<!--/g) ?? []).length > 0) return 'it adds a hidden HTML comment';
  if (/<\s*(?:script|iframe|object|embed|form|style|link|meta|img|svg)\b|javascript:|\bon\w+\s*=\s*["']/i.test(replacement) &&
    !/<\s*(?:script|iframe|object|embed|form|style|link|meta|img|svg)\b|javascript:|\bon\w+\s*=\s*["']/i.test(before)) {
    return 'it adds raw HTML';
  }
  if (count(replacement, '![') > count(before, '![')) return 'it adds an image';
  for (const url of added(urls(replacement), urls(before))) {
    if (!corpus.text.toLowerCase().includes(hostOf(url))) return `it adds a link to ${hostOf(url)}, which is in neither the page nor the code`;
  }
  const known = new Set(knownPages);
  for (const target of added(wikilinks(replacement), wikilinks(before))) {
    if (!known.has(target)) return `it links to a page that wasn't shown: ${target}`;
  }
  return null;
}

/**
 * Applies the edits that pass every check and explains the ones that don't.
 * @returns {{ markdown: string, accepted: object[], rejected: Array<{ edit: object, reason: string }> }}
 */
export function applyEdits(page, edits, { code, corpus, knownPages = [] }) {
  const locks = lockRanges(page);
  const accepted = [];
  const rejected = [];
  const reject = (edit, reason) => rejected.push({ edit, reason });

  for (const raw of Array.isArray(edits) ? edits : []) {
    const edit = {
      find: String(raw?.find ?? '').replace(/\r\n/g, '\n'),
      replace: String(raw?.replace ?? '').replace(/\r\n/g, '\n'),
      why: squash(raw?.why),
      evidence: Array.isArray(raw?.evidence) ? raw.evidence : [],
    };
    if (!edit.find.trim()) {
      reject(edit, 'it names no passage');
      continue;
    }
    if (edit.find === edit.replace) {
      reject(edit, 'it changes nothing');
      continue;
    }
    const start = page.indexOf(edit.find);
    if (start === -1) {
      reject(edit, 'the passage to replace is not on the page word for word');
      continue;
    }
    if (page.indexOf(edit.find, start + 1) !== -1) {
      reject(edit, 'the passage to replace appears more than once, so it is unclear which one is meant');
      continue;
    }
    const end = start + edit.find.length;
    // Only what differs counts: an edit may quote its surroundings to point at the right place.
    let from = 0;
    while (from < edit.find.length && from < edit.replace.length && edit.find[from] === edit.replace[from]) from += 1;
    let tail = 0;
    while (tail < edit.find.length - from && tail < edit.replace.length - from &&
      edit.find[edit.find.length - 1 - tail] === edit.replace[edit.replace.length - 1 - tail]) tail += 1;
    const changed = [start + from, end - tail];
    if (locks.some(([a, b]) => changed[0] < b && changed[1] > a)) {
      reject(edit, 'the passage is in a locked block, which only a person may change');
      continue;
    }
    if (accepted.some((other) => start < other.end && end > other.start)) {
      reject(edit, 'it overlaps another edit');
      continue;
    }
    const evidence = edit.evidence.map((e) => checkEvidence(e, code)).filter(Boolean);
    if (evidence.length === 0) {
      reject(edit, edit.evidence.length === 0 ? 'it quotes no code to support it' : 'the code it quotes is not in the file it names');
      continue;
    }
    const known = codeNames(edit.find);
    const unknown = [...codeNames(edit.replace)]
      .filter((name) => !known.has(name))
      .map((name) => missingFrom(name, corpus))
      .filter(Boolean);
    if (unknown.length > 0) {
      reject(edit, `it uses a name that is in neither the page nor the code: ${[...new Set(unknown)].join(', ')}`);
      continue;
    }
    const unsafe = unsafeText(edit.replace, edit.find, corpus, knownPages);
    if (unsafe) {
      reject(edit, unsafe);
      continue;
    }
    if (fences(edit.find) % 2 !== fences(edit.replace) % 2) {
      reject(edit, 'it leaves a code block open');
      continue;
    }
    accepted.push({ ...edit, evidence, start, end });
  }

  accepted.sort((a, b) => a.start - b.start);
  let markdown = '';
  let at = 0;
  for (const edit of accepted) {
    markdown += page.slice(at, edit.start) + edit.replace;
    at = edit.end;
  }
  markdown += page.slice(at);
  if (accepted.length > 0) markdown = markdown.replace(/\n{3,}/g, (gap, offset) => (page.includes(gap) ? gap : offset === 0 ? '' : '\n\n'));
  return { markdown, accepted, rejected };
}
