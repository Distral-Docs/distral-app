import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOOK_PATH = path.join(REPO_ROOT, 'plugins/antigravity/hooks/distral-sync-hook.mjs');

const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-hook-repo-'));
  tempDirs.push(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/Distral-Docs/demo.git'], {
    cwd: dir,
  });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

function makeTranscript(lines: unknown[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-hook-tr-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return file;
}

function runHook(payload: unknown, env: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, [HOOK_PATH], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, DISTRAL_AUTO_SYNC: '', DISTRAL_URL: '', DISTRAL_TOKEN: '', ...env },
  });
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout.trim()) as { decision?: string; reason?: string };
}

function runHookAsync(payload: unknown, env: Record<string, string> = {}) {
  return new Promise<{ decision?: string; reason?: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK_PATH], {
      env: { ...process.env, DISTRAL_AUTO_SYNC: '', DISTRAL_URL: '', DISTRAL_TOKEN: '', ...env },
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Hook exited ${code}`));
      resolve(JSON.parse(stdout.trim()) as { decision?: string; reason?: string });
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

describe('distral-sync-hook Stop hook', () => {
  it('stays silent when disabled, continuing, canceled, read-only, or already synced', () => {
    const repo = makeGitRepo();
    fs.writeFileSync(path.join(repo, 'docs.md'), '# Changed\n');
    const artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-hook-art-'));
    tempDirs.push(artifactDir);

    const editTranscript = makeTranscript([
      { role: 'user', content: 'edit docs' },
      { tool_name: 'edit_file', args: { Path: path.join(repo, 'docs.md') } },
    ]);

    expect(
      runHook(
        {
          hookEventName: 'Stop',
          conversationId: 'c1',
          cwd: repo,
          transcriptPath: editTranscript,
          artifactDirectoryPath: artifactDir,
          terminationReason: 'NO_TOOL_CALL',
        },
        { DISTRAL_AUTO_SYNC: 'off' },
      ),
    ).toEqual({});

    expect(
      runHook({
        hookEventName: 'Stop',
        conversationId: 'c2',
        cwd: repo,
        transcriptPath: editTranscript,
        artifactDirectoryPath: artifactDir,
        continuationActive: true,
      }),
    ).toEqual({});

    expect(
      runHook({
        hookEventName: 'Stop',
        conversationId: 'c3',
        cwd: repo,
        transcriptPath: editTranscript,
        artifactDirectoryPath: artifactDir,
        terminationReason: 'USER_CANCELED',
      }),
    ).toEqual({});

    const readOnlyTranscript = makeTranscript([
      { role: 'user', content: 'explain this' },
      { tool_name: 'read_file', args: { Path: 'README.md' } },
    ]);
    expect(
      runHook({
        hookEventName: 'Stop',
        conversationId: 'c4',
        cwd: repo,
        transcriptPath: readOnlyTranscript,
        artifactDirectoryPath: artifactDir,
        terminationReason: 'NO_TOOL_CALL',
      }),
    ).toEqual({});

    const syncedTranscript = makeTranscript([
      { role: 'user', content: 'edit docs' },
      { tool_name: 'edit_file', args: { Path: 'docs.md' } },
      {
        tool_name: 'call_mcp_tool',
        args: { ServerName: 'distral-docs_distral', ToolName: 'update_page' },
      },
    ]);
    expect(
      runHook({
        hookEventName: 'Stop',
        conversationId: 'c5',
        cwd: repo,
        transcriptPath: syncedTranscript,
        artifactDirectoryPath: artifactDir,
        terminationReason: 'NO_TOOL_CALL',
      }),
    ).toEqual({});
  });

  it('continues once for Antigravity, blocks once for Claude Code, and deduplicates repeat stops', () => {
    const repo = makeGitRepo();
    fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'docs/arch.md'), '# Arch\n');
    const artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-hook-art-'));
    tempDirs.push(artifactDir);

    const agyTranscript = makeTranscript([
      { role: 'user', content: 'update arch' },
      { tool_name: 'write_file', args: { Path: 'docs/arch.md' } },
    ]);
    const first = runHook({
      hookEventName: 'Stop',
      conversationId: 'agy-1',
      cwd: repo,
      transcriptPath: agyTranscript,
      artifactDirectoryPath: artifactDir,
      terminationReason: 'NO_TOOL_CALL',
    });
    expect(first.decision).toBe('continue');
    expect(first.reason).toContain('Distral-Docs/demo');
    expect(first.reason).toContain('docs/arch.md');

    const second = runHook({
      hookEventName: 'Stop',
      conversationId: 'agy-1',
      cwd: repo,
      transcriptPath: agyTranscript,
      artifactDirectoryPath: artifactDir,
      terminationReason: 'NO_TOOL_CALL',
    });
    expect(second).toEqual({});

    const ccTranscript = makeTranscript([
      { role: 'user', message: { content: 'update arch' } },
      { role: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: {} }] } },
    ]);
    const ccEnv = { HOME: artifactDir, USERPROFILE: artifactDir };
    const ccRes = runHook(
      {
        session_id: 'cc-1',
        hook_event_name: 'Stop',
        cwd: repo,
        transcript_path: ccTranscript,
      },
      ccEnv,
    );
    expect(ccRes.decision).toBe('block');
    expect(ccRes.reason).toContain('docs/arch.md');

    const ccSecond = runHook(
      {
        session_id: 'cc-1',
        hook_event_name: 'Stop',
        cwd: repo,
        transcript_path: ccTranscript,
      },
      ccEnv,
    );
    expect(ccSecond).toEqual({});
  });

  it('respects live /api/sync/affected response for off, empty, and matched pages', async () => {
    const repo = makeGitRepo();
    fs.writeFileSync(path.join(repo, 'auth.ts'), 'export const a = 1;\n');
    const artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-hook-art-'));
    tempDirs.push(artifactDir);
    const transcript = makeTranscript([
      { role: 'user', content: 'change auth' },
      { tool_name: 'write_file', args: { Path: 'auth.ts' } },
    ]);

    let reply: unknown = { auto_sync_mode: 'off', affected: [{ page_path: 'wiki/default/auth.md' }] };
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    const env = { DISTRAL_URL: url, DISTRAL_TOKEN: 'tok_test' };

    expect(
      await runHookAsync(
        {
          hookEventName: 'Stop',
          conversationId: 'api-off',
          cwd: repo,
          transcriptPath: transcript,
          artifactDirectoryPath: artifactDir,
          terminationReason: 'NO_TOOL_CALL',
        },
        env,
      ),
    ).toEqual({});

    reply = { auto_sync_mode: 'direct_when_in_scope', affected: [] };
    expect(
      await runHookAsync(
        {
          hookEventName: 'Stop',
          conversationId: 'api-empty',
          cwd: repo,
          transcriptPath: transcript,
          artifactDirectoryPath: artifactDir,
          terminationReason: 'NO_TOOL_CALL',
        },
        env,
      ),
    ).toEqual({});

    reply = {
      auto_sync_mode: 'propose',
      affected: [{ page_path: 'wiki/default/auth-arch.md' }],
    };
    const matched = await runHookAsync(
      {
        hookEventName: 'Stop',
        conversationId: 'api-hit',
        cwd: repo,
        transcriptPath: transcript,
        artifactDirectoryPath: artifactDir,
        terminationReason: 'NO_TOOL_CALL',
      },
      env,
    );
    expect(matched.decision).toBe('continue');
    expect(matched.reason).toContain('wiki/default/auth-arch.md');
    expect(matched.reason).toContain('propose_change');
  });
});
