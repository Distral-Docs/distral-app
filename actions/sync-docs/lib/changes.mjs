/**
 * Works out which commits a workflow run is about, and reads the code from Git.
 *
 * Everything here only reads the checkout. Commit ids come from the event GitHub
 * wrote for the run, are checked to look like commit ids, and are never put
 * through a shell.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ZERO_SHA = /^0+$/;

const NOISE_FILENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
]);
const NOISE_PREFIXES = ['.git/', 'node_modules/', 'dist/', 'build/', '.next/', 'coverage/'];

export function isNoiseFile(filePath) {
  const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  if (NOISE_PREFIXES.some((p) => norm.startsWith(p))) return true;
  const base = path.posix.basename(norm);
  return NOISE_FILENAMES.has(base) || base.endsWith('.map') || base.endsWith('.snap');
}

/** Files that usually hold credentials. Their contents never leave the runner. */
export function isSecretFile(filePath) {
  const base = path.posix.basename(filePath).toLowerCase();
  if (/^\.env(\..+)?$/.test(base)) return !/\.(example|sample|template)$/.test(base);
  return (
    /\.(pem|key|p12|pfx|jks|keystore)$/.test(base) ||
    /^id_(rsa|dsa|ecdsa|ed25519)$/.test(base) ||
    ['.npmrc', '.netrc', '.pypirc', '.htpasswd', 'credentials.json', 'service-account.json'].includes(base)
  );
}

export function isTestFile(filePath) {
  return /(^|\/)(tests?|__tests__|spec|e2e|fixtures|__mocks__)\//i.test(filePath) || /[._-](test|spec)\.[a-z]+$/i.test(filePath) || /(^|\/)test_[^/]+\.py$/.test(filePath);
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{35}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

/** Replaces strings that look like live credentials. A safety net, not a secret scanner. */
export function redactSecrets(text) {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[removed: looks like a secret]');
  return out;
}

export class Repo {
  constructor(cwd = process.cwd()) {
    this.cwd = cwd;
    this.cache = new Map();
  }

  git(args, options = {}) {
    return execFileSync('git', args, {
      cwd: this.cwd,
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      ...options,
    });
  }

  tryGit(args, options) {
    try {
      return this.git(args, options);
    } catch {
      return null;
    }
  }

  hasCommit(sha) {
    return this.tryGit(['cat-file', '-e', `${sha}^{commit}`]) !== null;
  }

  /** Makes sure a commit named by the event is here; a shallow checkout often lacks the older one. */
  ensureCommit(sha) {
    if (!SHA.test(sha) || ZERO_SHA.test(sha)) return false;
    if (this.hasCommit(sha)) return true;
    this.tryGit(['fetch', '--no-tags', '--quiet', '--depth=1', 'origin', sha], { timeout: 120_000 });
    return this.hasCommit(sha);
  }

  resolve(rev) {
    const out = this.tryGit(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
    return out ? out.trim() : null;
  }

  /** `{ status, path, old_path? }` for every file that differs, renames followed. */
  changedFiles(base, head) {
    const out = this.git(['diff', '--name-status', '-z', '-M', '--no-ext-diff', base, head]);
    const parts = out.split('\0');
    const files = [];
    for (let i = 0; i < parts.length - 1; ) {
      const status = parts[i][0];
      if (status === 'R' || status === 'C') {
        files.push({ status, old_path: parts[i + 1], path: parts[i + 2] });
        i += 3;
      } else {
        files.push({ status, path: parts[i + 1] });
        i += 2;
      }
    }
    return files;
  }

  diff(base, head, file) {
    const paths = file.old_path ? [file.old_path, file.path] : [file.path];
    return (
      this.tryGit(
        ['diff', '-M', '-U8', '--no-color', '--no-ext-diff', '--no-textconv', base, head, '--', ...paths.map((p) => `:(literal)${p}`)],
      ) ?? ''
    );
  }

  /** A file's text at a commit, or null when it isn't there, is binary or is over 1 MB. */
  read(rev, filePath) {
    const key = `${rev}:${filePath}`;
    if (this.cache.has(key)) return this.cache.get(key);
    let text = null;
    const size = Number(this.tryGit(['cat-file', '-s', key]) ?? NaN);
    if (size <= 1024 * 1024) {
      text = this.tryGit(['cat-file', 'blob', key]);
      if (text !== null && text.includes('\0')) text = null;
    }
    this.cache.set(key, text);
    return text;
  }

  /** Lines of tracked code that contain `word`, as `{ path, line, text }`. Documentation doesn't count. */
  grep(rev, word, limit = 20) {
    const out = this.tryGit([
      'grep', '-n', '-I', '-w', '-F', '-z', '-e', word, rev, '--',
      '.', ':(exclude)*.md', ':(exclude)*.mdx', ':(exclude)*.lock', ':(exclude)*lock.json', ':(exclude)*.snap',
    ]);
    if (!out) return [];
    const hits = [];
    for (const line of out.split('\n')) {
      const [where, number, ...rest] = line.split('\0');
      if (!where || rest.length === 0) continue;
      const file = where.slice(rev.length + 1);
      if (isNoiseFile(file) || isSecretFile(file)) continue;
      hits.push({ path: file, line: Number(number), text: rest.join('\0').slice(0, 300) });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}

function readEvent(env) {
  try {
    return JSON.parse(fs.readFileSync(String(env.GITHUB_EVENT_PATH), 'utf8'));
  } catch {
    return {};
  }
}

/**
 * The two commits to compare. Works for a push (every commit in it), a merged pull request
 * (merge commit, squash or rebase) and an open one; otherwise the last commit.
 */
export function resolveChange(repo, env = process.env) {
  const event = readEvent(env);
  const pr = event.pull_request ?? null;
  const facts = {
    event: String(env.GITHUB_EVENT_NAME ?? ''),
    merged: pr ? pr.merged === true : null,
    fork: pr ? Boolean(pr.head?.repo?.fork) || (pr.head?.repo?.full_name ?? '') !== (pr.base?.repo?.full_name ?? '') : false,
  };

  const givenBase = String(env.INPUT_BASE_SHA ?? '').trim();
  if (givenBase) {
    const head = repo.resolve('HEAD');
    if (!repo.ensureCommit(givenBase)) {
      throw new Error(`base-sha ${givenBase.slice(0, 12)} isn't in this checkout. Set fetch-depth: 0 on actions/checkout.`);
    }
    return { ...facts, base: givenBase, head };
  }

  const head = repo.resolve('HEAD');
  if (!head) return { ...facts, base: null, head: null };

  if (typeof event.before === 'string' && typeof event.after === 'string') {
    if (repo.ensureCommit(event.before)) return { ...facts, base: event.before, head };
  }

  const parent = repo.resolve('HEAD^1');
  if (!parent) return { ...facts, base: null, head };

  // A rebase merge leaves one commit per PR commit, so the last one alone isn't the whole change.
  // The event says how many files the PR changed; use that to tell it from a squash.
  if (pr?.merged === true && Number(pr.commits) > 1 && !repo.resolve('HEAD^2')) {
    const count = (base) => (base ? repo.changedFiles(base, head).length : -1);
    if (count(parent) !== Number(pr.changed_files)) {
      const start = repo.resolve(`HEAD~${Number(pr.commits)}`);
      if (start && count(start) === Number(pr.changed_files)) return { ...facts, base: start, head };
    }
  }
  return { ...facts, base: parent, head };
}

/** Paths to match against pages: both names of a renamed file, without lockfiles and build output. */
export function pathsToMatch(files) {
  const out = new Set();
  for (const file of files) {
    for (const p of [file.path, file.old_path]) if (p && !isNoiseFile(p)) out.add(p);
  }
  return [...out];
}
