#!/usr/bin/env node
/**
 * Zero-dependency PR/commit sync runner for Distral Docs (`actions/sync-docs`).
 *
 * Calls POST /api/sync/affected with the changed files and repo name.
 * - If auto_sync_mode === 'off' or zero pages match, exits cleanly without writing.
 * - In `comment` (or `auto`) mode, posts one idempotent review comment per matched page
 *   citing the PR/commit and matched code files, notifying page watchers.
 * - In `propose` mode, stages one idempotent reviewable proposal per matched page with
 *   structured PR/commit `sources` for human approval in Review & Activity.
 * - In `rewrite` mode, a model the team configured writes the page's full update. Every edit
 *   has to quote the code that supports it, and the result is a proposal for a person to approve.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Repo, isNoiseFile, isTestFile, pathsToMatch, resolveChange } from './lib/changes.mjs';
import { ModelConfigError, createModel, readModelConfig } from './lib/model.mjs';
import { reviewerNote } from './lib/reviewer-note.mjs';
import { DEFAULT_MAX_CHARS, rewritePage } from './lib/rewrite.mjs';

/** The files this run is about: the ones given, or what the push or pull request changed. */
export function getChangedFiles(rawFiles, repo = new Repo(), env = process.env) {
  if (rawFiles && rawFiles.trim()) {
    return [...new Set(rawFiles.split(/\r?\n/).map((f) => f.trim()).filter((f) => !isNoiseFile(f)))];
  }
  try {
    const change = resolveChange(repo, env);
    if (change.base) return pathsToMatch(repo.changedFiles(change.base, change.head));
    // A repository's first commit has nothing to compare with, so everything in it is new.
    return repo.git(['ls-tree', '-r', '-z', '--name-only', 'HEAD']).split('\0').filter((f) => !isNoiseFile(f));
  } catch {
    return [];
  }
}

function writeOutputs(outputs) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${String(v)}`);
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`);
}

function buildRefLabel(repo, prNumber, commitSha) {
  if (prNumber) return `${repo}#${prNumber}`;
  if (commitSha) return `${repo}@${commitSha.slice(0, 7)}`;
  return repo || 'repository change';
}

async function apiJson(baseUrl, token, method, route, body) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(`${method} ${route} failed (${res.status}): ${json?.message ?? text.slice(0, 200)}`);
  }
  return json;
}

const STICKY_MARKER = '<!-- distral-docs-sync -->';

function sanitizeInlineTitle(raw) {
  // Prevent PR titles from triggering @mention notifications, HTML tags, or Markdown link injection in Distral comments.
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/([\\@[\]<>`])/g, '\\$1')
    .trim();
}

async function findStickyIssueComment(apiBase, githubToken, owner, repoName, prNumber) {
  for (let page = 1; page <= 10; page += 1) {
    const listRoute = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues/${encodeURIComponent(prNumber)}/comments?per_page=100&page=${page}`;
    const comments = await githubApiJson(apiBase, githubToken, 'GET', listRoute);
    if (!Array.isArray(comments) || comments.length === 0) return null;
    const hit = comments.find((c) => String(c?.body ?? '').includes(STICKY_MARKER));
    if (hit) return hit;
    if (comments.length < 100) return null;
  }
  return null;
}
/**
 * On a push there is no pull request in the event, but GitHub's own merge and squash commits
 * name it: "Merge pull request #12 from ..." or "Title (#12)".
 */
function pullRequestFromPush(env, repo) {
  let message = '';
  try {
    message = String(JSON.parse(fs.readFileSync(String(env.GITHUB_EVENT_PATH), 'utf8'))?.head_commit?.message ?? '');
  } catch {
    return null;
  }
  const [subject, , body] = message.split('\n');
  const merge = subject?.match(/^Merge pull request #(\d+) from /);
  const squash = subject?.match(/^(.*\S)\s+\(#(\d+)\)$/);
  const number = merge?.[1] ?? squash?.[2];
  if (!number) return null;
  const server = String(env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/$/, '');
  return {
    number,
    title: merge ? String(body ?? '').trim() : squash[1],
    url: REPO_PATTERN.test(repo) ? `${server}/${repo}/pull/${number}` : '',
  };
}

const VALID_MODES = new Set(['auto', 'comment', 'propose', 'rewrite', 'pr-comment', 'summary-only']);
const REPO_PATTERN = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/;
const PR_NUMBER_PATTERN = /^\d+$/;

function parseFallbackMode(raw) {
  const value = String(raw ?? 'auto').trim().toLowerCase();
  if (!value || value === 'auto') return 'auto';
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Invalid include-search-fallback "${raw}". Expected auto, true, or false.`);
}

function distralPageUrl(baseUrl, pagePath) {
  return `${baseUrl}/?page=${encodeURIComponent(pagePath)}`;
}

function escapeMarkdownCell(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/`/g, '\\`')
    .replace(/\r?\n/g, ' ');
}

function buildStepSummary({ refLabel, mode, baseUrl, affectedRes, affected, actions, skipped }) {
  const lines = ['### Distral Docs Sync', ''];
  if (skipped === 'no_files') {
    lines.push(`Skipped for \`${refLabel}\`: no non-noise changed files detected.`);
    return lines.join('\n');
  }
  if (skipped === 'auto_sync_off') {
    lines.push(`Skipped for \`${refLabel}\`: workspace \`auto_sync_mode\` is set to \`off\`.`);
    return lines.join('\n');
  }
  if (skipped === 'no_affected_pages') {
    lines.push(`No matching Distral Docs pages found for \`${refLabel}\`.`);
    if (affectedRes?.mapped_pages_count === 0) {
      lines.push('');
      lines.push(
        '> Tip: 0 pages in this workspace declare `code_paths` yet. Open **Connect AI → GitHub PR sync** to copy the AI mapping prompt and map pages deterministically.',
      );
    }
    return lines.join('\n');
  }

  lines.push(`Mode: \`${mode}\` · Workspace policy: \`${affectedRes?.auto_sync_mode ?? 'unknown'}\` · Matched: **${affected.length}** page(s) for \`${refLabel}\``);
  lines.push('');
  lines.push('| Page | Match | Files / Patterns | Action |');
  lines.push('| --- | --- | --- | --- |');
  for (let i = 0; i < affected.length; i += 1) {
    const page = affected[i];
    const act = actions[i];
    const link = `[${escapeMarkdownCell(page.title || page.page_path)}](${distralPageUrl(baseUrl, page.page_path)})`;
    const matchKind = page.matched_by === 'code_path' ? '`code_path`' : '`search` (fallback)';
    const details =
      page.matched_by === 'code_path'
        ? [...(page.matched_patterns ?? []), ...(page.matched_files ?? [])].map((v) => `\`${escapeMarkdownCell(v)}\``).join(', ')
        : '—';
    const actionLabel = act ? `\`${act.action}\`` : '—';
    lines.push(`| ${link} | ${matchKind} | ${details} | ${actionLabel} |`);
  }

  if (affectedRes?.mapped_pages_count === 0) {
    lines.push('');
    lines.push(
      '> Tip: Matched via search fallback because 0 pages declare `code_paths` yet. Add `code_paths` (or run the mapping prompt from **Connect AI → GitHub PR sync**) for deterministic matching.',
    );
  }
  return lines.join('\n');
}

async function githubApiJson(apiBase, githubToken, method, route, body) {
  const res = await fetch(`${apiBase}${route}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${githubToken}`,
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(`GitHub API ${method} ${route} failed (${res.status}): ${json?.message ?? text.slice(0, 200)}`);
  }
  return json;
}

function buildPrPreviewComment({ baseUrl, refLabel, affected, mappedPagesCount }) {
  if (affected.length === 0) {
    return [
      STICKY_MARKER,
      '### Distral Docs',
      `No canonical Distral Docs pages match the changes in \`${refLabel}\`.`,
    ].join('\n');
  }
  const lines = [
    STICKY_MARKER,
    `### Distral Docs pages affected (${affected.length})`,
    '',
  ];
  for (const page of affected) {
    const url = distralPageUrl(baseUrl, page.page_path);
    const title = page.title || page.page_path;
    const filesNote =
      Array.isArray(page.matched_files) && page.matched_files.length > 0
        ? ` — matched ${page.matched_files.map((f) => `\`${f}\``).join(', ')}`
        : page.matched_by === 'search'
          ? ' — matched via search fallback'
          : '';
    lines.push(`- [${title}](${url}) (\`${page.page_path}\`)${filesNote}`);
  }
  if (mappedPagesCount === 0) {
    lines.push('');
    lines.push(
      '_Tip: 0 pages declare `code_paths` yet. Add `code_paths` via **Connect AI → GitHub PR sync** for deterministic matching._',
    );
  }
  return lines.join('\n');
}

/** Whether a text names this change. `demo#4` is not in a text about `demo#42`. */
function mentionsRef(value, refLabel) {
  const text = String(value ?? '');
  for (let at = text.indexOf(refLabel); at !== -1; at = text.indexOf(refLabel, at + 1)) {
    if (!/[0-9a-f]/i.test(text[at + refLabel.length] ?? '')) return true;
  }
  return false;
}

function readCount(raw, name, fallback, min, max) {
  const value = String(raw ?? '').trim();
  if (!value) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(`Invalid ${name} "${raw}". Expected a whole number from ${min} to ${max}.`);
  }
  return Number(value);
}

/** Shows on the run's page in GitHub. Goes to stderr, because stdout carries the JSON result. */
function warn(message) {
  process.stderr.write(`::warning title=Distral Docs Sync::${String(message).replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}\n`);
}

async function inParallel(items, limit, run) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await run(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Up to three pages the affected one links to, for terms and facts it relies on. */
async function readLinkedPages(page, getPage) {
  const targets = [...new Set((page.outgoing_links ?? []).map((l) => l?.target_path).filter((p) => p && p !== page.page_path))];
  const pages = [];
  for (const target of targets.slice(0, 3)) {
    try {
      const linked = await getPage(target);
      pages.push({ path: linked.page_path, title: linked.frontmatter?.title ?? target, markdown: String(linked.content_markdown ?? '') });
    } catch {
      // A broken link, or a page this token can't read.
    }
  }
  return pages;
}

/** Rewrites describe what is on the main branch, so an open pull request gets none. */
function rewriteSkipReason(git, env, hasToken) {
  let change;
  try {
    change = resolveChange(git, env);
  } catch {
    return null; // reported when the change is read
  }
  if (change.merged === false) {
    return { code: 'not_merged', text: 'Skipped: this pull request isn\'t merged. `rewrite` updates pages for code that has landed. Use `pr-comment` to preview the affected pages.' };
  }
  if (change.fork && !hasToken) {
    return {
      code: 'fork_without_secrets',
      text: 'Skipped: GitHub gives no secrets to runs from forks. Run this workflow on `push` to your main branch instead, which covers merged pull requests from forks too.',
    };
  }
  return null;
}

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|swift)$/i;

/** New files no page tracks, apart from tests, lock files and documents. */
function newUntrackedFiles(changedFiles, affected) {
  const tracked = new Set(affected.flatMap((p) => p.matched_files ?? []));
  return changedFiles
    .filter((f) => f.status === 'A' && !tracked.has(f.path) && !isNoiseFile(f.path) && !isTestFile(f.path) && !/\.(md|mdx|txt)$/i.test(f.path))
    .map((f) => f.path);
}

export async function runSync(env = process.env, { cwd = process.cwd(), model: givenModel, nonce } = {}) {
  const git = new Repo(cwd);
  const baseUrl = String(env.INPUT_DISTRAL_URL ?? '').trim().replace(/\/$/, '').replace(/\/mcp$/, '');
  const token = String(env.INPUT_DISTRAL_TOKEN ?? '').trim();
  const githubToken = String(env.INPUT_GITHUB_TOKEN ?? '').trim();
  const repo = String(env.INPUT_REPO ?? env.GITHUB_REPOSITORY ?? '').trim();
  let prNumber = String(env.INPUT_PR_NUMBER ?? '').trim();
  let prTitle = String(env.INPUT_PR_TITLE ?? '').trim();
  let prUrl = String(env.INPUT_PR_URL ?? '').trim();
  if (!prNumber) {
    const pushed = pullRequestFromPush(env, repo);
    if (pushed) {
      prNumber = pushed.number;
      prTitle ||= pushed.title;
      prUrl ||= pushed.url;
    }
  }
  const commitSha = String(env.INPUT_COMMIT_SHA ?? env.GITHUB_SHA ?? '').trim();
  const mode = String(env.INPUT_MODE ?? 'auto').trim().toLowerCase();
  const workspace = String(env.INPUT_WORKSPACE ?? '').trim() || undefined;
  const includeFallback = parseFallbackMode(env.INPUT_INCLUDE_SEARCH_FALLBACK);

  if (mode === 'rewrite') {
    const reason = rewriteSkipReason(git, env, Boolean(token));
    if (reason) {
      writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
      return { skipped: reason.code, affected: [], actions: [], step_summary: `### Distral Docs Sync\n\n${reason.text}` };
    }
  }
  if (!baseUrl || !token) {
    throw new Error('INPUT_DISTRAL_URL and INPUT_DISTRAL_TOKEN are required');
  }
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Invalid mode "${mode}". Expected auto, comment, propose, rewrite, pr-comment, or summary-only.`);
  }
  if (mode === 'pr-comment') {
    if (!githubToken) {
      throw new Error('INPUT_GITHUB_TOKEN is required when mode is "pr-comment".');
    }
    if (!REPO_PATTERN.test(repo)) {
      throw new Error(`Invalid repository "${repo}" for mode "pr-comment". Expected "owner/repo".`);
    }
    if (!PR_NUMBER_PATTERN.test(prNumber)) {
      throw new Error(`Invalid pr-number "${prNumber}" for mode "pr-comment". Expected a numeric PR number.`);
    }
  }

  // Read the model settings first, so a missing key fails the run before anything is posted.
  const model = mode === 'rewrite' ? (givenModel ?? createModel(readModelConfig(env))) : null;

  const maxPages = readCount(env.INPUT_MAX_PAGES, 'max-pages', 5, 1, 25);
  const maxChars = readCount(env.INPUT_MAX_INPUT_CHARS, 'max-input-chars', DEFAULT_MAX_CHARS, 10_000, 2_000_000);

  const refLabel = buildRefLabel(repo, prNumber, commitSha);
  const files = getChangedFiles(env.INPUT_FILES ?? '', git, env);
  if (files.length === 0) {
    const step_summary = buildStepSummary({ refLabel, mode, baseUrl, affected: [], actions: [], skipped: 'no_files' });
    writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
    return { skipped: 'no_files', affected: [], actions: [], step_summary };
  }

  const affectedRes = await apiJson(baseUrl, token, 'POST', '/api/sync/affected', {
    files: files.slice(0, 200),
    ...(repo ? { repo } : {}),
    ...(workspace ? { workspace } : {}),
    include_search_fallback: includeFallback,
    ...(mode === 'rewrite' ? { limit: 25 } : {}),
  });

  const affected = Array.isArray(affectedRes?.affected) ? affectedRes.affected : [];
  if (affectedRes?.auto_sync_mode === 'off') {
    const step_summary = buildStepSummary({ refLabel, mode, baseUrl, affectedRes, affected: [], actions: [], skipped: 'auto_sync_off' });
    writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
    return { skipped: 'auto_sync_off', affected: [], actions: [], step_summary };
  }

  const actions = [];

  if (mode === 'pr-comment') {
    const [, owner, repoName] = repo.match(REPO_PATTERN);
    const apiBase = String(env.GITHUB_API_URL || 'https://api.github.com').trim().replace(/\/$/, '');
    const existing = await findStickyIssueComment(apiBase, githubToken, owner, repoName, prNumber);

    if (affected.length === 0 && !existing) {
      const step_summary = buildStepSummary({ refLabel, mode, baseUrl, affectedRes, affected: [], actions: [], skipped: 'no_affected_pages' });
      writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
      return { skipped: 'no_affected_pages', affected: [], actions: [], step_summary };
    }

    const body = buildPrPreviewComment({
      baseUrl,
      refLabel,
      affected,
      mappedPagesCount: affectedRes?.mapped_pages_count ?? 0,
    });
    if (existing && PR_NUMBER_PATTERN.test(String(existing.id ?? ''))) {
      await githubApiJson(
        apiBase,
        githubToken,
        'PATCH',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues/comments/${encodeURIComponent(String(existing.id))}`,
        { body },
      );
      actions.push({ page_path: affected.map((p) => p.page_path).join(',') || 'pr', action: 'pr_comment_updated', comment_id: existing.id });
    } else {
      const created = await githubApiJson(
        apiBase,
        githubToken,
        'POST',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues/${encodeURIComponent(prNumber)}/comments`,
        { body },
      );
      actions.push({ page_path: affected.map((p) => p.page_path).join(',') || 'pr', action: 'pr_comment_created', comment_id: created?.id ?? null });
    }

    const affectedPaths = affected.map((p) => p.page_path);
    const step_summary = buildStepSummary({
      refLabel,
      mode,
      baseUrl,
      affectedRes,
      affected,
      actions: affected.map(() => actions[0]),
      skipped: affected.length === 0 ? 'no_affected_pages' : undefined,
    });
    writeOutputs({
      'affected-count': affectedPaths.length,
      'affected-pages': JSON.stringify(affectedPaths),
      'actions-taken': JSON.stringify(actions),
    });
    return {
      auto_sync_mode: affectedRes.auto_sync_mode,
      mapped_pages_count: affectedRes?.mapped_pages_count ?? null,
      affected: affectedPaths,
      actions,
      step_summary,
    };
  }

  const proposeUntracked =
    String(env.INPUT_PROPOSE_UNTRACKED ?? '').trim().toLowerCase() === 'true' && (mode === 'propose' || mode === 'rewrite');
  if (affected.length === 0 && !proposeUntracked) {
    const step_summary = buildStepSummary({ refLabel, mode, baseUrl, affectedRes, affected: [], actions: [], skipped: 'no_affected_pages' });
    writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
    return { skipped: 'no_affected_pages', affected: [], actions: [], step_summary };
  }

  if (mode === 'summary-only') {
    const affectedPaths = affected.map((p) => p.page_path);
    for (const page of affected) {
      actions.push({ page_path: page.page_path, action: 'listed' });
    }
    const step_summary = buildStepSummary({ refLabel, mode, baseUrl, affectedRes, affected, actions });
    writeOutputs({
      'affected-count': affectedPaths.length,
      'affected-pages': JSON.stringify(affectedPaths),
      'actions-taken': JSON.stringify(actions),
    });
    return {
      auto_sync_mode: affectedRes.auto_sync_mode,
      mapped_pages_count: affectedRes?.mapped_pages_count ?? null,
      affected: affectedPaths,
      actions,
      step_summary,
    };
  }

  const effectiveMode = mode === 'propose' || mode === 'rewrite' ? mode : 'comment';

  let earlierProposals = [];
  if (effectiveMode !== 'comment') {
    // A rewrite or page someone already declined isn't written again when the workflow is re-run.
    const routes = ['/api/proposals?status=pending_review', ...(effectiveMode === 'rewrite' || proposeUntracked ? ['/api/proposals'] : [])];
    for (const route of routes) {
      const propList = await apiJson(baseUrl, token, 'GET', route);
      earlierProposals.push(...(Array.isArray(propList?.proposals) ? propList.proposals : []));
    }
  }

  const sources = [];
  if (prNumber) {
    sources.push({
      type: 'pr',
      ref: `${repo}#${prNumber}`,
      ...(prTitle ? { title: prTitle } : {}),
      ...(prUrl ? { url: prUrl } : {}),
    });
  }
  if (commitSha) {
    sources.push({
      type: 'commit',
      ref: commitSha.slice(0, 12),
      ...(prTitle ? { title: prTitle } : {}),
    });
  }

  const describeChange = (page) => {
    const matchedFiles =
      Array.isArray(page.matched_files) && page.matched_files.length > 0
        ? page.matched_files
        : files.slice(0, 8);
    const safePrTitle = prTitle ? sanitizeInlineTitle(prTitle) : '';
    return {
      fileList: matchedFiles.map((f) => `\`${f}\``).join(', '),
      titlePart: safePrTitle ? ` — ${safePrTitle}` : '',
      rawTitlePart: prTitle ? ` — ${prTitle.replace(/[\r\n]+/g, ' ').trim()}` : '',
      linkPart: prUrl ? `[${refLabel}](${prUrl})` : `\`${refLabel}\``,
    };
  };

  const alreadyProposed = (page) =>
    earlierProposals.some((p) => {
      if (p.target_path !== page.page_path) return false;
      const propSources = p.payload?.sources ?? [];
      const refHit =
        Array.isArray(propSources) &&
        propSources.some((s) => s?.ref === `${repo}#${prNumber}` || (commitSha && s?.ref === commitSha.slice(0, 12)));
      return refHit || mentionsRef(p.payload?.change_summary, refLabel);
    });

  /** Asks a person to look at the page, once per change. */
  const leaveComment = async (page, reason) => {
    const { fileList, titlePart, linkPart } = describeChange(page);
    const existing = await apiJson(baseUrl, token, 'GET', `/api/comments?path=${encodeURIComponent(page.page_path)}`);
    const threads = Array.isArray(existing?.comments) ? existing.comments : [];
    const alreadyPosted = threads.some(
      (t) =>
        mentionsRef(t.body, refLabel) ||
        (Array.isArray(t.replies) && t.replies.some((r) => mentionsRef(r.body, refLabel))),
    );
    if (alreadyPosted) return { page_path: page.page_path, action: 'skipped_duplicate_comment' };

    const fallbackHint =
      affectedRes?.mapped_pages_count === 0 && page.matched_by === 'search'
        ? [
            '',
            '_Matched via search fallback because 0 pages declare `code_paths` yet. Add `code_paths` for deterministic matching._',
          ]
        : [];
    const body = [
      `Code changed in ${linkPart}${titlePart} affecting this page (${fileList}).`,
      '',
      'Please verify whether any facts, diagrams, or steps here need updating.',
      ...(reason ? ['', `No update was written for you: ${reason}.`] : []),
      ...fallbackHint,
    ].join('\n');
    await apiJson(baseUrl, token, 'POST', '/api/comments', { page_path: page.page_path, body });
    return { page_path: page.page_path, action: 'commented' };
  };

  const getPage = (pagePath) => apiJson(baseUrl, token, 'GET', `/api/page?path=${encodeURIComponent(pagePath)}`);

  const proposeNote = async (page) => {
    if (alreadyProposed(page)) return { page_path: page.page_path, action: 'skipped_duplicate_proposal' };
    const { fileList, titlePart, rawTitlePart, linkPart } = describeChange(page);
    const currentPage = await getPage(page.page_path);
    const note = [
      `> [!NOTE] Code updated in ${linkPart}${titlePart}`,
      `> Changed files: ${fileList}. Review and replace this note with any updated behavior, then approve.`,
    ].join('\n');
    const updatedBody = `${currentPage.content_markdown.trimEnd()}\n\n${note}\n`;
    const res = await apiJson(baseUrl, token, 'POST', '/api/proposals', {
      operation: 'update',
      page_path: page.page_path,
      expected_revision: currentPage.revision,
      content_markdown: updatedBody,
      change_summary: `Review doc updates for ${refLabel}${rawTitlePart}`,
      sources,
    });
    return { page_path: page.page_path, action: 'proposed', proposal_id: res?.id ?? res?.proposal?.id ?? null };
  };

  const proposeRewrite = async (page, change, changedFiles) => {
    if (alreadyProposed(page)) return { page_path: page.page_path, action: 'skipped_duplicate_proposal' };
    const currentPage = await getPage(page.page_path);
    const result = await rewritePage({
      repo: git,
      change,
      files: changedFiles,
      page: {
        path: page.page_path,
        title: page.title,
        markdown: String(currentPage.content_markdown ?? '').replace(/\r\n/g, '\n'),
        matched_files: page.matched_files,
      },
      linkedPages: await readLinkedPages(currentPage, getPage),
      refs: { label: refLabel, title: prTitle },
      model,
      maxChars,
      nonce: nonce ?? randomBytes(6).toString('hex'),
    });
    const tooLong = result.unread.length > 0 ? `the change to ${result.unread.slice(0, 5).join(', ')} is too long to read in one go` : '';
    if (result.outcome === 'unread') {
      return leaveComment(page, tooLong || 'the changed files are not text, or may hold credentials');
    }
    if (result.outcome === 'no_change') {
      // Nothing to approve. If a person still has to settle something, say so on the page.
      if (result.open.length === 0 && result.stillNamed.length === 0 && !tooLong) {
        return { page_path: page.page_path, action: 'still_accurate' };
      }
      const what = [...result.open.map((o) => o.reason), ...result.stillNamed.map((n) => `the page still mentions ${n}, which the code no longer has`), ...(tooLong ? [tooLong] : [])];
      return leaveComment(page, what.join(' ').replace(/[.\s]+$/, '').replace(/([\\@[\]<>])/g, '\\$1').slice(0, 1500));
    }

    const res = await apiJson(baseUrl, token, 'POST', '/api/proposals', {
      operation: 'update',
      page_path: page.page_path,
      expected_revision: currentPage.revision,
      content_markdown: result.markdown,
      change_summary: `Update for ${refLabel}${describeChange(page).rawTitlePart}`,
      sources,
      drafted_with: model.label.slice(0, 200),
    });
    const proposalId = res?.id ?? null;
    const action = {
      page_path: page.page_path,
      action: result.outcome === 'retire' ? 'proposed_retirement' : 'proposed_rewrite',
      proposal_id: proposalId,
      edits: result.edits.length,
      to_check: result.open.length + (result.stillNamed?.length ?? 0),
    };
    try {
      await apiJson(baseUrl, token, 'POST', '/api/comments', {
        proposal_id: proposalId,
        body: reviewerNote({ refLabel, result, modelLabel: model.label }),
      });
    } catch (err) {
      warn(`${page.page_path}: the proposal is there, but its note about the code could not be posted. ${err.message}`);
    }
    return action;
  };

  /** Suggests a page for a new source file, which starts to follow that file once somebody approves it. */
  const proposePage = async (file) => {
    const name = path.posix.basename(file, path.posix.extname(file));
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'new-code';
    const page_path = `wiki/${workspace || 'default'}/${slug}.md`;
    if (alreadyProposed({ page_path })) return { page_path, action: 'skipped_duplicate_proposal' };
    const { rawTitlePart, linkPart } = describeChange({ matched_files: [file] });
    try {
      const res = await apiJson(baseUrl, token, 'POST', '/api/proposals', {
        operation: 'create',
        page_path,
        title: name,
        page_type: 'reference',
        content_markdown: `\`${file}\` is new in ${linkPart}, and no page covers it yet.\n\nReplace this text with what the code does and who uses it, or reject the page.\n`,
        code_paths: [repo ? `${repo}:${file}` : file],
        change_summary: `New page for ${file} from ${refLabel}${rawTitlePart}`,
        sources,
      });
      return { page_path, action: 'proposed_page', proposal_id: res?.id ?? null };
    } catch (err) {
      warn(`No page was suggested for ${file}: ${err.message}`);
      return { page_path, action: 'failed', failed: true };
    }
  };

  let uncovered = [];
  if (effectiveMode === 'rewrite') {
    const change = resolveChange(git, env);
    if (!change.base) {
      throw new Error('mode "rewrite" needs the code before the change. Set fetch-depth: 0 on actions/checkout.');
    }
    const changedFiles = git.changedFiles(change.base, change.head);
    uncovered = newUntrackedFiles(changedFiles, affected);
    actions.push(
      ...(await inParallel(affected, 3, async (page, i) => {
        if (i >= maxPages) return leaveComment(page, `this change affects more than ${maxPages} pages, the limit set in max-pages`);
        try {
          return await proposeRewrite(page, change, changedFiles);
        } catch (err) {
          if (err instanceof ModelConfigError) throw err;
          warn(`${page.page_path}: ${err.message}`);
          return { ...(await leaveComment(page, 'the rewrite failed, and the workflow log says why')), failed: true };
        }
      })),
    );
  } else {
    for (const page of affected) {
      actions.push(effectiveMode === 'propose' ? await proposeNote(page) : await leaveComment(page));
    }
  }

  const suggested = [];
  if (proposeUntracked) {
    const change = resolveChange(git, env);
    if (!change.base) warn('propose-untracked needs the code before the change. Set fetch-depth: 0 on actions/checkout.');
    const added = change.base ? newUntrackedFiles(git.changedFiles(change.base, change.head), affected) : [];
    for (const file of added.filter((f) => SOURCE_FILE.test(f)).slice(0, 3)) suggested.push({ file, ...(await proposePage(file)) });
    actions.push(...suggested);
  }

  const affectedPaths = affected.map((p) => p.page_path);
  let step_summary = buildStepSummary({ refLabel, mode: effectiveMode, baseUrl, affectedRes, affected, actions });
  if (suggested.length > 0) {
    step_summary += `\n\nPages suggested for new files: ${suggested.map((s) => `\`${escapeMarkdownCell(s.file)}\` (\`${s.action}\`)`).join(', ')}.`;
  }
  if (model) {
    const { calls, input_tokens, output_tokens } = model.usage;
    if (uncovered.length > 0) {
      const shown = uncovered.slice(0, 10).map((f) => `\`${escapeMarkdownCell(f)}\``).join(', ');
      step_summary += `\n\nNew code that no page tracks: ${shown}${uncovered.length > 10 ? ` and ${uncovered.length - 10} more` : ''}. \`rewrite\` updates pages, it doesn't start new ones.`;
    }
    step_summary += `\n\nWritten with \`${model.label}\`: ${calls} requests, ${input_tokens} tokens in, ${output_tokens} out.`;
  }
  writeOutputs({
    'affected-count': affectedPaths.length,
    'affected-pages': JSON.stringify(affectedPaths),
    'actions-taken': JSON.stringify(actions),
  });
  return {
    auto_sync_mode: affectedRes.auto_sync_mode,
    mapped_pages_count: affectedRes?.mapped_pages_count ?? null,
    affected: affectedPaths,
    actions,
    ...(model ? { usage: model.usage } : {}),
    step_summary,
  };
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  runSync()
    .then((summary) => {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
