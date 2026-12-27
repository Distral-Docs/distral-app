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
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

function isNoiseFile(filePath) {
  const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  if (NOISE_PREFIXES.some((p) => norm.startsWith(p))) return true;
  const base = path.posix.basename(norm);
  return NOISE_FILENAMES.has(base) || base.endsWith('.map') || base.endsWith('.snap');
}

export function getChangedFiles(rawFiles) {
  if (rawFiles && rawFiles.trim()) {
    return [...new Set(rawFiles.split(/\r?\n/).map((f) => f.trim()).filter((f) => !isNoiseFile(f)))];
  }
  // Comparing with the first parent also covers merge commits, for which diff-tree prints nothing.
  // A repository's very first commit has no parent, so that one still uses diff-tree.
  for (const args of [
    ['diff', '--name-only', 'HEAD^1', 'HEAD'],
    ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', 'HEAD'],
  ]) {
    try {
      const out = execFileSync('git', args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      return [...new Set(out.split(/\r?\n/).map((f) => f.trim()).filter((f) => !isNoiseFile(f)))];
    } catch {
      // Try the next one.
    }
  }
  return [];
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
const VALID_MODES = new Set(['auto', 'comment', 'propose', 'pr-comment', 'summary-only']);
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

export async function runSync(env = process.env) {
  const baseUrl = String(env.INPUT_DISTRAL_URL ?? '').trim().replace(/\/$/, '').replace(/\/mcp$/, '');
  const token = String(env.INPUT_DISTRAL_TOKEN ?? '').trim();
  const githubToken = String(env.INPUT_GITHUB_TOKEN ?? '').trim();
  const repo = String(env.INPUT_REPO ?? env.GITHUB_REPOSITORY ?? '').trim();
  const prNumber = String(env.INPUT_PR_NUMBER ?? '').trim();
  const prTitle = String(env.INPUT_PR_TITLE ?? '').trim();
  const prUrl = String(env.INPUT_PR_URL ?? '').trim();
  const commitSha = String(env.INPUT_COMMIT_SHA ?? env.GITHUB_SHA ?? '').trim();
  const mode = String(env.INPUT_MODE ?? 'auto').trim().toLowerCase();
  const workspace = String(env.INPUT_WORKSPACE ?? '').trim() || undefined;
  const includeFallback = parseFallbackMode(env.INPUT_INCLUDE_SEARCH_FALLBACK);

  if (!baseUrl || !token) {
    throw new Error('INPUT_DISTRAL_URL and INPUT_DISTRAL_TOKEN are required');
  }
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Invalid mode "${mode}". Expected auto, comment, propose, pr-comment, or summary-only.`);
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

  const refLabel = buildRefLabel(repo, prNumber, commitSha);
  const files = getChangedFiles(env.INPUT_FILES ?? '');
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

  if (affected.length === 0) {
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

  const effectiveMode = mode === 'propose' ? 'propose' : 'comment';

  let pendingProposals = [];
  if (effectiveMode === 'propose') {
    const propList = await apiJson(baseUrl, token, 'GET', '/api/proposals?status=pending_review');
    pendingProposals = Array.isArray(propList?.proposals) ? propList.proposals : [];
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

  for (const page of affected) {
    const matchedFiles =
      Array.isArray(page.matched_files) && page.matched_files.length > 0
        ? page.matched_files
        : files.slice(0, 8);
    const fileList = matchedFiles.map((f) => `\`${f}\``).join(', ');
    const safePrTitle = prTitle ? sanitizeInlineTitle(prTitle) : '';
    const titlePart = safePrTitle ? ` — ${safePrTitle}` : '';
    const rawTitlePart = prTitle ? ` — ${prTitle.replace(/[\r\n]+/g, ' ').trim()}` : '';
    const linkPart = prUrl ? `[${refLabel}](${prUrl})` : `\`${refLabel}\``;

    if (effectiveMode === 'comment') {
      const existing = await apiJson(
        baseUrl,
        token,
        'GET',
        `/api/comments?path=${encodeURIComponent(page.page_path)}`,
      );
      const threads = Array.isArray(existing?.comments) ? existing.comments : [];
      const alreadyPosted = threads.some(
        (t) =>
          String(t.body ?? '').includes(refLabel) ||
          (Array.isArray(t.replies) && t.replies.some((r) => String(r.body ?? '').includes(refLabel))),
      );
      if (alreadyPosted) {
        actions.push({ page_path: page.page_path, action: 'skipped_duplicate_comment' });
        continue;
      }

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
        ...fallbackHint,
      ].join('\n');
      await apiJson(baseUrl, token, 'POST', '/api/comments', {
        page_path: page.page_path,
        body,
      });
      actions.push({ page_path: page.page_path, action: 'commented' });
    } else {
      const alreadyProposed = pendingProposals.some((p) => {
        if (p.target_path !== page.page_path) return false;
        const propSources = p.payload?.sources ?? [];
        const refHit =
          Array.isArray(propSources) &&
          propSources.some((s) => s?.ref === `${repo}#${prNumber}` || (commitSha && s?.ref === commitSha.slice(0, 12)));
        const summaryHit = String(p.payload?.change_summary ?? '').includes(refLabel);
        return refHit || summaryHit;
      });
      if (alreadyProposed) {
        actions.push({ page_path: page.page_path, action: 'skipped_duplicate_proposal' });
        continue;
      }

      const currentPage = await apiJson(
        baseUrl,
        token,
        'GET',
        `/api/page?path=${encodeURIComponent(page.page_path)}`,
      );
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
      actions.push({ page_path: page.page_path, action: 'proposed', proposal_id: res?.id ?? res?.proposal?.id ?? null });
    }
  }

  const affectedPaths = affected.map((p) => p.page_path);
  const step_summary = buildStepSummary({ refLabel, mode: effectiveMode, baseUrl, affectedRes, affected, actions });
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
