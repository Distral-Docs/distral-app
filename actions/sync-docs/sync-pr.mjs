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

function getChangedFiles(rawFiles) {
  if (rawFiles && rawFiles.trim()) {
    return [...new Set(rawFiles.split(/\r?\n/).map((f) => f.trim()).filter((f) => !isNoiseFile(f)))];
  }
  try {
    const out = execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    return [...new Set(out.split(/\r?\n/).map((f) => f.trim()).filter((f) => !isNoiseFile(f)))];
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

export async function runSync(env = process.env) {
  const baseUrl = String(env.INPUT_DISTRAL_URL ?? '').trim().replace(/\/$/, '');
  const token = String(env.INPUT_DISTRAL_TOKEN ?? '').trim();
  const repo = String(env.INPUT_REPO ?? env.GITHUB_REPOSITORY ?? '').trim();
  const prNumber = String(env.INPUT_PR_NUMBER ?? '').trim();
  const prTitle = String(env.INPUT_PR_TITLE ?? '').trim();
  const prUrl = String(env.INPUT_PR_URL ?? '').trim();
  const commitSha = String(env.INPUT_COMMIT_SHA ?? env.GITHUB_SHA ?? '').trim();
  const mode = String(env.INPUT_MODE ?? 'auto').trim().toLowerCase();
  const workspace = String(env.INPUT_WORKSPACE ?? '').trim() || undefined;
  const includeFallback = String(env.INPUT_INCLUDE_SEARCH_FALLBACK ?? 'false').trim().toLowerCase() === 'true';

  if (!baseUrl || !token) {
    throw new Error('INPUT_DISTRAL_URL and INPUT_DISTRAL_TOKEN are required');
  }
  if (!['auto', 'comment', 'propose'].includes(mode)) {
    throw new Error(`Invalid mode "${mode}". Expected auto, comment, or propose.`);
  }

  const files = getChangedFiles(env.INPUT_FILES ?? '');
  if (files.length === 0) {
    const summary = { skipped: 'no_files', affected: [], actions: [] };
    writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
    return summary;
  }

  const affectedRes = await apiJson(baseUrl, token, 'POST', '/api/sync/affected', {
    files: files.slice(0, 200),
    ...(repo ? { repo } : {}),
    ...(workspace ? { workspace } : {}),
    include_search_fallback: includeFallback,
  });

  const affected = Array.isArray(affectedRes?.affected) ? affectedRes.affected : [];
  if (affectedRes?.auto_sync_mode === 'off') {
    const summary = { skipped: 'auto_sync_off', affected: [], actions: [] };
    writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
    return summary;
  }
  if (affected.length === 0) {
    const summary = { skipped: 'no_affected_pages', affected: [], actions: [] };
    writeOutputs({ 'affected-count': 0, 'affected-pages': '[]', 'actions-taken': '[]' });
    return summary;
  }

  const refLabel = buildRefLabel(repo, prNumber, commitSha);
  const effectiveMode = mode === 'propose' ? 'propose' : 'comment';
  const actions = [];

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
    const titlePart = prTitle ? ` — ${prTitle}` : '';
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

      const body = [
        `Code changed in ${linkPart}${titlePart} affecting this page (${fileList}).`,
        '',
        'Please verify whether any facts, diagrams, or steps here need updating.',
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
        change_summary: `Review doc updates for ${refLabel}${titlePart}`,
        sources,
      });
      actions.push({ page_path: page.page_path, action: 'proposed', proposal_id: res?.id ?? res?.proposal?.id ?? null });
    }
  }

  const affectedPaths = affected.map((p) => p.page_path);
  writeOutputs({
    'affected-count': affectedPaths.length,
    'affected-pages': JSON.stringify(affectedPaths),
    'actions-taken': JSON.stringify(actions),
  });
  return { auto_sync_mode: affectedRes.auto_sync_mode, affected: affectedPaths, actions };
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
