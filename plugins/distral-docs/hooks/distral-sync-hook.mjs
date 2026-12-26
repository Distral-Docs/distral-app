#!/usr/bin/env node
/**
 * Deterministic Stop hook for Distral Docs (Antigravity & Claude Code compatible).
 *
 * Fires right before the agent finishes a turn. Silently exits `{}` unless:
 *  1. This turn made real code/doc/infra edits (or a commit/PR),
 *  2. No Distral write tool was already called during this turn,
 *  3. This hook has not already prompted for the exact same change set, and
 *  4. (When DISTRAL_URL + DISTRAL_TOKEN are set) POST /api/sync/affected finds matching pages
 *     and auto_sync_mode !== 'off'.
 *
 * Always fails open (`{}`) so a hook error never blocks the user.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DISTRAL_WRITE_TOOLS = new Set([
  'update_page',
  'create_page',
  'propose_change',
  'ingest_observation',
  'capture_brainstorm',
]);

const EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'replace_file_content',
  'multi_replace_file_content',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
]);

const SHELL_TOOLS = new Set(['run_command', 'Bash']);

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

const MAX_TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const FRESH_COMMIT_MAX_AGE_MS = 5 * 60 * 1000;

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function isNoiseFile(filePath) {
  const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  if (NOISE_PREFIXES.some((p) => norm.startsWith(p))) return true;
  const base = path.posix.basename(norm);
  if (NOISE_FILENAMES.has(base)) return true;
  if (base.endsWith('.map') || base.endsWith('.snap')) return true;
  return false;
}

function runGit(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function readTranscriptTail(transcriptPath) {
  if (!transcriptPath) return '';
  let fd;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size === 0) return '';
    const start = Math.max(0, stat.size - MAX_TRANSCRIPT_TAIL_BYTES);
    const length = stat.size - start;
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function isUserBoundary(lineObj) {
  if (!lineObj || typeof lineObj !== 'object') return false;
  const role = String(lineObj.role || lineObj.type || '').toLowerCase();
  if (role === 'user' || role === 'user_input' || role === 'human') {
    const content = lineObj.message?.content ?? lineObj.content;
    if (Array.isArray(content) && content.every((c) => c?.type === 'tool_result')) {
      return false;
    }
    return true;
  }
  if (lineObj.event === 'user_message' || lineObj.source === 'user') return true;
  return false;
}

function toolNameMatchesDistralWrite(name) {
  if (!name) return false;
  for (const writeTool of DISTRAL_WRITE_TOOLS) {
    if (name === writeTool || name.endsWith(`__${writeTool}`) || name.endsWith(`:${writeTool}`)) {
      return true;
    }
  }
  return false;
}

function scanCurrentTurn(transcriptPath) {
  const raw = readTranscriptTail(transcriptPath);
  if (!raw) return { foundTranscript: false, mutated: false, committed: false, synced: false };

  const lines = raw.split(/\r?\n/).filter(Boolean);
  let startIdx = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (isUserBoundary(parsed)) {
        startIdx = i + 1;
        break;
      }
    } catch {
      // Ignore partial leading line or non-JSON line.
    }
  }

  let mutated = false;
  let committed = false;
  let synced = false;

  const inspectToolCall = (name, argsObj) => {
    if (typeof name !== 'string') return;
    if (toolNameMatchesDistralWrite(name)) {
      synced = true;
      return;
    }
    if (name === 'call_mcp_tool' && toolNameMatchesDistralWrite(argsObj?.ToolName)) {
      synced = true;
      return;
    }
    if (EDIT_TOOLS.has(name)) {
      mutated = true;
      return;
    }
    if (SHELL_TOOLS.has(name)) {
      const cmd = String(argsObj?.CommandLine ?? argsObj?.command ?? '');
      if (/\bgit\s+commit\b|\bgh\s+pr\s+create\b/.test(cmd)) {
        committed = true;
        mutated = true;
      }
    }
  };

  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    // Antigravity compact/full transcript shapes.
    if (parsed.tool_name || parsed.toolName) {
      inspectToolCall(parsed.tool_name ?? parsed.toolName, parsed.args ?? parsed.tool_args ?? {});
    }
    if (Array.isArray(parsed.tool_calls)) {
      for (const tc of parsed.tool_calls) {
        inspectToolCall(tc?.name ?? tc?.function?.name, tc?.args ?? tc?.arguments ?? {});
      }
    }
    if (parsed.toolCall?.name) {
      inspectToolCall(parsed.toolCall.name, parsed.toolCall.args ?? {});
    }
    // Claude Code assistant message content blocks.
    const content = parsed.message?.content ?? parsed.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === 'tool_use') {
          inspectToolCall(block.name, block.input ?? {});
        }
      }
    }
    // Fallback string check for MCP write tool names in truncated compact records.
    if (typeof parsed.name === 'string' && toolNameMatchesDistralWrite(parsed.name)) {
      synced = true;
    }
  }

  return { foundTranscript: true, mutated, committed, synced };
}

function parsePorcelainFiles(porcelain) {
  const files = [];
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.length < 4) continue;
    let file = line.slice(3).trim();
    const arrowIdx = file.indexOf(' -> ');
    if (arrowIdx !== -1) file = file.slice(arrowIdx + 4).trim();
    if (file.startsWith('"') && file.endsWith('"')) file = file.slice(1, -1);
    if (file) files.push(file);
  }
  return files;
}

function detectRepoName(repoRoot) {
  const remote = runGit(repoRoot, ['remote', 'get-url', 'origin']);
  if (remote) {
    const match = remote.match(/[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
    if (match?.[1]) return match[1];
  }
  return path.basename(repoRoot);
}

function collectChangedFiles(cwd, includeRecentCommit) {
  const repoRoot = runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!repoRoot) return null;

  const headSha = runGit(repoRoot, ['rev-parse', 'HEAD']) || 'no-head';
  const files = new Set();

  for (const f of parsePorcelainFiles(runGit(repoRoot, ['status', '--porcelain', '-uall']))) {
    if (!isNoiseFile(f)) files.add(f);
  }

  if (includeRecentCommit) {
    const commitFiles = runGit(repoRoot, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']);
    for (const f of commitFiles.split(/\r?\n/).filter(Boolean)) {
      if (!isNoiseFile(f)) files.add(f);
    }
  } else {
    const headTsRaw = runGit(repoRoot, ['log', '-1', '--format=%ct']);
    const headMs = Number.parseInt(headTsRaw, 10) * 1000;
    if (Number.isFinite(headMs) && Date.now() - headMs <= FRESH_COMMIT_MAX_AGE_MS) {
      const commitFiles = runGit(repoRoot, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']);
      for (const f of commitFiles.split(/\r?\n/).filter(Boolean)) {
        if (!isNoiseFile(f)) files.add(f);
      }
    }
  }

  return {
    repoRoot,
    repo: detectRepoName(repoRoot),
    headSha,
    files: [...files].sort(),
  };
}

function stateFilePath(artifactDirectoryPath) {
  if (artifactDirectoryPath) {
    return path.join(artifactDirectoryPath, 'scratch', 'distral-sync-hook-state.json');
  }
  const home = os.homedir();
  return home ? path.join(home, '.distral', 'sync-hook-state.json') : null;
}

function readState(file) {
  if (!file) return {};
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeState(file, state) {
  if (!file) return;
  try {
    const entries = Object.entries(state);
    const pruned =
      entries.length > 100
        ? Object.fromEntries(
            entries
              .sort((a, b) => (b[1]?.checkedAt ?? 0) - (a[1]?.checkedAt ?? 0))
              .slice(0, 100),
          )
        : state;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(pruned), { mode: 0o600 });
  } catch {
    // Non-fatal: fail open.
  }
}

async function queryAffectedPages(repo, files) {
  const baseUrl = process.env.DISTRAL_URL?.trim().replace(/\/$/, '');
  const token = process.env.DISTRAL_TOKEN?.trim();
  if (!baseUrl || !token) return null;

  try {
    const res = await fetch(`${baseUrl}/api/sync/affected`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        repo,
        files: files.slice(0, 200),
        include_search_fallback: true,
      }),
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

export async function evaluateStopHook(input) {
  const optOut = String(process.env.DISTRAL_AUTO_SYNC ?? '').trim().toLowerCase();
  if (optOut === '0' || optOut === 'false' || optOut === 'off') return {};

  if (!input || typeof input !== 'object') return {};

  const isAntigravity =
    Boolean(input.hookEventName) || Boolean(input.conversationId) || Boolean(input.artifactDirectoryPath);

  if (input.continuationActive === true || input.stop_hook_active === true) return {};
  if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') return {};

  const cwd = input.cwd || (Array.isArray(input.workspacePaths) ? input.workspacePaths[0] : '') || process.cwd();
  const transcriptPath = input.transcriptPath || input.transcript_path || '';
  const turn = scanCurrentTurn(transcriptPath);

  if (turn.synced) return {};
  if (turn.foundTranscript && !turn.mutated) return {};

  const gitInfo = collectChangedFiles(cwd, turn.committed);
  if (!gitInfo || gitInfo.files.length === 0) return {};

  const stateFile = stateFilePath(input.artifactDirectoryPath);
  const stateKey = String(input.conversationId || input.session_id || gitInfo.repoRoot);
  const sig = createHash('sha256')
    .update(`${gitInfo.headSha}\n${gitInfo.files.join('\n')}`)
    .digest('hex')
    .slice(0, 16);
  const state = readState(stateFile);
  if (state[stateKey]?.sig === sig) return {};

  const apiResult = await queryAffectedPages(gitInfo.repo, gitInfo.files);
  if (apiResult) {
    if (apiResult.auto_sync_mode === 'off') return {};
    if (Array.isArray(apiResult.affected) && apiResult.affected.length === 0) {
      state[stateKey] = { sig, checkedAt: Date.now() };
      writeState(stateFile, state);
      return {};
    }
  }

  state[stateKey] = { sig, checkedAt: Date.now() };
  writeState(stateFile, state);

  const previewFiles = gitInfo.files.slice(0, 8).join(', ');
  const moreFiles = gitInfo.files.length > 8 ? ` (+${gitInfo.files.length - 8} more)` : '';
  const matchedPages = Array.isArray(apiResult?.affected)
    ? apiResult.affected.map((p) => p.page_path).filter(Boolean)
    : [];
  const modeHint =
    apiResult?.auto_sync_mode === 'propose'
      ? 'Use propose_change so a human reviews the diff in Review & Activity.'
      : 'Use update_page via coding-agent-docs (with expected_revision and structured sources) when docs are in scope, or propose_change otherwise.';

  const targetHint =
    matchedPages.length > 0
      ? `Matched Distral page(s): ${matchedPages.join(', ')}. Read them and sync any outdated facts.`
      : `Call find_affected_pages (repo: "${gitInfo.repo}", files: changed paths) or search_knowledge to find matching existing pages.`;

  const reason = [
    `Distral Docs sync check: ${gitInfo.repo} changed ${previewFiles}${moreFiles} without updating Distral Docs this turn.`,
    targetHint,
    `${modeHint} Do not create brand-new pages unprompted; if no existing Distral page covers this change, say so briefly and finish.`,
  ].join(' ');

  return isAntigravity
    ? { decision: 'continue', reason }
    : { decision: 'block', reason };
}

async function main() {
  const raw = readStdin().trim();
  if (!raw) {
    emit({});
    return;
  }
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    emit({});
    return;
  }
  const result = await evaluateStopHook(input);
  emit(result);
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch(() => emit({}));
}
