import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

interface TestServer {
  baseUrl: string;
  instance: DistralAppInstance;
  dataDir: string;
  stop: () => Promise<void>;
}

async function startTestServer(options?: {
  dataDir?: string;
  keepDataDir?: boolean;
  extraEnv?: Record<string, string>;
}): Promise<TestServer> {
  const dataDir = options?.dataDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'distral-pilot-')));
  if (!options?.keepDataDir) {
    cleanups.push(async () => {
      await fs.rm(dataDir, { recursive: true, force: true });
    });
  }

  let currentInstance: DistralAppInstance | null = null;
  const server = serve({
    fetch: (req) => currentInstance!.app.fetch(req),
    hostname: '127.0.0.1',
    port: 0,
  }) as unknown as http.Server;

  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once('listening', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 3333;
  const baseUrl = `http://127.0.0.1:${port}`;

  const config = loadServerConfig({
    PORT: String(port),
    HOST: '127.0.0.1',
    BASE_URL: baseUrl,
    DATA_DIR: dataDir,
    LOCAL_ADMIN_USERNAME: 'admin',
    LOCAL_ADMIN_PASSWORD: 'pilot-admin-password-123',
    JWT_SECRET: 'pilot-jwt-secret-must-be-at-least-32-chars!',
    ...(options?.extraEnv ?? {}),
  });

  currentInstance = await createDistralApp(config);
  const inst = currentInstance;

  let closed = false;
  const stop = async () => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolve) => {
      server.close(() => {
        inst.close();
        resolve();
      });
    });
  };
  cleanups.push(stop);

  return { baseUrl, instance: inst, dataDir, stop };
}

async function connectMcpClient(baseUrl: string, token: string, name: string): Promise<{
  client: Client;
  close: () => Promise<void>;
}> {
  const client = new Client({ name, version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await client.close().catch(() => {});
  };
  cleanups.push(close);
  return { client, close };
}

function parseToolJson(result: { content: Array<{ type: string; text?: string }>; isError?: boolean }) {
  const text = result.content.find((c) => c.type === 'text')?.text ?? '{}';
  return {
    isError: result.isError === true,
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

async function loginAsAdminCookie(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'admin',
      password: 'pilot-admin-password-123',
    }),
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie');
  expect(cookie).toBeTruthy();
  return cookie!.split(';')[0]!;
}

describe('4-Test Pre-Launch Pilot (ATR-102) & Voice Capture (ATR-124)', () => {
  it('Pilot Test 1: switches assistants over MCP and cites verified status + exact Git revision', async () => {
    const srv = await startTestServer();
    const patA = createPat(srv.instance.authStore, {
      label: 'assistant-a',
      subject: 'claude-desktop@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });
    const patB = createPat(srv.instance.authStore, {
      label: 'assistant-b',
      subject: 'codex-cli@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });

    const { client: assistantA } = await connectMcpClient(srv.baseUrl, patA.token, 'assistant-a');
    const { client: assistantB } = await connectMcpClient(srv.baseUrl, patB.token, 'assistant-b');

    const created = parseToolJson(
      (await assistantA.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/eng/session-storage.md',
          title: 'Session Storage Decision',
          page_type: 'decision',
          tags: ['auth', 'storage'],
          content_markdown: '# Session Storage Decision\n\nUse Postgres-backed sessions with 7-day rolling expiry.\n',
          actor: 'claude-desktop@local',
          client: 'claude-desktop',
          authorization_basis: {
            mode: 'user_directed',
            user_intent_summary: 'Record session storage architecture decision',
          },
        },
      })) as never,
    );
    expect(created.isError).toBe(false);

    // Human verifies the page via Web API
    const adminCookie = await loginAsAdminCookie(srv.baseUrl);
    const verifyRes = await fetch(`${srv.baseUrl}/api/page/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        page_path: 'wiki/eng/session-storage.md',
        expected_revision: created.data.revision,
        note: 'Reviewed against production config',
      }),
    });
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as {
      revision: string;
      verified_at: string;
      verified_by: string;
    };

    // Assistant B searches and reads the verified decision
    const search = parseToolJson(
      (await assistantB.callTool({
        name: 'search_knowledge',
        arguments: { query: 'Postgres-backed sessions' },
      })) as never,
    );
    expect(search.isError).toBe(false);
    const hit = (search.data.hits as Array<Record<string, unknown>>).find(
      (h) => h.page_path === 'wiki/eng/session-storage.md',
    );
    expect(hit).toMatchObject({
      verification_status: 'verified',
      verified_at: verified.verified_at,
      verified_by: verified.verified_by,
      superseded_by: null,
      revision: verified.revision,
    });

    const read = parseToolJson(
      (await assistantB.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/eng/session-storage.md' },
      })) as never,
    );
    expect(read.isError).toBe(false);
    expect(read.data).toMatchObject({
      verification_status: 'verified',
      verified_at: verified.verified_at,
      verified_by: verified.verified_by,
      superseded_by: null,
      revision: verified.revision,
    });

    const revInfo = parseToolJson(
      (await assistantB.callTool({
        name: 'get_revision',
        arguments: { commit_sha: verified.revision },
      })) as never,
    );
    expect(revInfo.isError).toBe(false);
    expect(revInfo.data.mode).toBe('detail');
    expect((revInfo.data.revision as Record<string, unknown>).commitSha).toBe(verified.revision);
  });

  it('Pilot Test 2: flags unverified, expired, superseded, and pending_proposal pages accurately', async () => {
    const srv = await startTestServer();
    const pat = createPat(srv.instance.authStore, {
      label: 'pilot-agent',
      subject: 'agent@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });
    const { client } = await connectMcpClient(srv.baseUrl, pat.token, 'pilot-agent');
    const adminCookie = await loginAsAdminCookie(srv.baseUrl);

    const created = parseToolJson(
      (await client.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/ops/deploy-guide.md',
          title: 'Deploy Guide v1',
          page_type: 'runbook',
          content_markdown: '# Deploy Guide v1\n\nDeploy blue-green cluster alpha.\n',
          actor: 'agent@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Write deploy guide v1' },
        },
      })) as never,
    );
    expect(created.isError).toBe(false);

    // 2a. Verify then edit → clears verification to unverified
    const verify1 = (await (
      await fetch(`${srv.baseUrl}/api/page/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          page_path: 'wiki/ops/deploy-guide.md',
          expected_revision: created.data.revision,
        }),
      })
    ).json()) as { revision: string };

    const updated = parseToolJson(
      (await client.callTool({
        name: 'update_page',
        arguments: {
          page_path: 'wiki/ops/deploy-guide.md',
          expected_revision: verify1.revision,
          content_markdown: '# Deploy Guide v1\n\nDeploy blue-green cluster alpha with canary step.\n',
          actor: 'agent@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Add canary step' },
        },
      })) as never,
    );
    expect(updated.isError).toBe(false);

    const unverifiedRead = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/ops/deploy-guide.md' },
      })) as never,
    );
    expect(unverifiedRead.data).toMatchObject({
      verification_status: 'unverified',
      verified_at: null,
      verified_by: null,
    });
    const unverifiedSearch = parseToolJson(
      (await client.callTool({
        name: 'search_knowledge',
        arguments: { query: 'canary step' },
      })) as never,
    );
    const unverifiedHit = (unverifiedSearch.data.hits as Array<Record<string, unknown>>).find(
      (h) => h.page_path === 'wiki/ops/deploy-guide.md',
    );
    expect(unverifiedHit).toMatchObject({
      verification_status: 'unverified',
      verified_at: null,
      verified_by: null,
    });

    // 2b. Re-verify then backdate verified_at beyond review interval → expired
    const verify2 = (await (
      await fetch(`${srv.baseUrl}/api/page/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          page_path: 'wiki/ops/deploy-guide.md',
          expected_revision: updated.data.revision,
          review_interval_days: 30,
        }),
      })
    ).json()) as { revision: string };

    const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
    const rawFile = await srv.instance.knowledge.store.readRawRepoFile('wiki/ops/deploy-guide.md');
    const backdated = rawFile.replace(/verified_at:\s*["']?[^"'\n]+["']?/, `verified_at: "${oldDate}"`);
    await srv.instance.knowledge.store.commitFilesAtomic(
      [{ relPath: 'wiki/ops/deploy-guide.md', content: backdated }],
      {
        operation: 'test_backdate',
        summary: 'Backdate verified_at for expiration test',
        actor: 'admin',
        subject: 'admin',
        client: 'test',
        pageIds: ['dst_ops_deploy_guide'],
        intent: 'Simulate expired verification',
      },
    );
    await srv.instance.knowledge.rebuildIndex();

    const expiredRead = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/ops/deploy-guide.md' },
      })) as never,
    );
    expect(expiredRead.data.verification_status).toBe('expired');
    const expiredSearch = parseToolJson(
      (await client.callTool({
        name: 'search_knowledge',
        arguments: { query: 'canary step' },
      })) as never,
    );
    const expiredHit = (expiredSearch.data.hits as Array<Record<string, unknown>>).find(
      (h) => h.page_path === 'wiki/ops/deploy-guide.md',
    );
    expect(expiredHit?.verification_status).toBe('expired');

    // 2c. Pending proposal overrides verified → pending_proposal; reject restores verified
    const verify3 = (await (
      await fetch(`${srv.baseUrl}/api/page/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          page_path: 'wiki/ops/deploy-guide.md',
          expected_revision: expiredRead.data.revision,
        }),
      })
    ).json()) as { revision: string };
    expect(verify3.revision).toBeTruthy();

    const proposed = parseToolJson(
      (await client.callTool({
        name: 'propose_change',
        arguments: {
          operation: 'update',
          page_path: 'wiki/ops/deploy-guide.md',
          expected_revision: verify3.revision,
          content_markdown: '# Deploy Guide v1\n\nProposed rollback tweak.\n',
          actor: 'agent@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Propose rollback tweak' },
        },
      })) as never,
    );
    expect(proposed.isError).toBe(false);

    const pendingRead = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/ops/deploy-guide.md' },
      })) as never,
    );
    expect(pendingRead.data).toMatchObject({
      verification_status: 'pending_proposal',
      pending_proposal_count: 1,
    });
    const pendingSearch = parseToolJson(
      (await client.callTool({
        name: 'search_knowledge',
        arguments: { query: 'canary step' },
      })) as never,
    );
    const pendingHit = (pendingSearch.data.hits as Array<Record<string, unknown>>).find(
      (h) => h.page_path === 'wiki/ops/deploy-guide.md',
    );
    expect(pendingHit).toMatchObject({
      verification_status: 'pending_proposal',
      pending_proposal_count: 1,
    });

    // Web API reflects the same pending_proposal status
    const apiPage = (await (
      await fetch(`${srv.baseUrl}/api/page?path=${encodeURIComponent('wiki/ops/deploy-guide.md')}`, {
        headers: { cookie: adminCookie },
      })
    ).json()) as Record<string, unknown>;
    expect(apiPage).toMatchObject({
      verification_status: 'pending_proposal',
      pending_proposal_count: 1,
    });

    const rejected = parseToolJson(
      (await client.callTool({
        name: 'resolve_proposal',
        arguments: {
          proposal_id: proposed.data.id,
          action: 'reject',
          resolution_note: 'Keep current runbook',
          actor: 'admin',
          client: 'cli',
        },
      })) as never,
    );
    expect(rejected.isError).toBe(false);

    const restoredRead = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/ops/deploy-guide.md' },
      })) as never,
    );
    expect(restoredRead.data.verification_status).toBe('verified');
    expect(restoredRead.data.pending_proposal_count).toBeUndefined();

    // 2d. Superseding page sets status=superseded and superseded_by on old page
    const v2 = parseToolJson(
      (await client.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/ops/deploy-guide-v2.md',
          title: 'Deploy Guide v2',
          page_type: 'runbook',
          content_markdown: '# Deploy Guide v2\n\nUse automated rolling deploys.\n',
          actor: 'agent@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Write deploy guide v2' },
        },
      })) as never,
    );
    const superseded = parseToolJson(
      (await client.callTool({
        name: 'link_pages',
        arguments: {
          action: 'supersede',
          source_path: 'wiki/ops/deploy-guide-v2.md',
          target_path: 'wiki/ops/deploy-guide.md',
          expected_revision: v2.data.revision,
          target_expected_revision: verify3.revision,
          decision_summary: 'Replaced by v2 automated deploys',
          actor: 'agent@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Supersede v1 guide' },
        },
      })) as never,
    );
    expect(superseded.isError).toBe(false);

    const supRead = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/ops/deploy-guide.md' },
      })) as never,
    );
    expect(supRead.data.superseded_by).toBe('wiki/ops/deploy-guide-v2.md');
    expect((supRead.data.frontmatter as Record<string, unknown>).status).toBe('superseded');

    const supSearch = parseToolJson(
      (await client.callTool({
        name: 'search_knowledge',
        arguments: { query: 'canary step' },
      })) as never,
    );
    const supHit = (supSearch.data.hits as Array<Record<string, unknown>>).find(
      (h) => h.page_path === 'wiki/ops/deploy-guide.md',
    );
    expect(supHit).toMatchObject({
      status: 'superseded',
      superseded_by: 'wiki/ops/deploy-guide-v2.md',
    });
    void verify2;
  });

  it('Pilot Test 3: enforces scopes, workspace ACLs, human-only verification, human:lock, proposals, and raw capture', async () => {
    const srv = await startTestServer();
    const readerPat = createPat(srv.instance.authStore, {
      label: 'reader-eng',
      subject: 'reader@local',
      scopes: ['knowledge:read'],
      workspaces: ['eng'],
      actorType: 'agent',
    });
    const writerPat = createPat(srv.instance.authStore, {
      label: 'writer-eng',
      subject: 'writer@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['eng'],
      actorType: 'agent',
    });
    const rawCapPat = createPat(srv.instance.authStore, {
      label: 'raw-writer',
      subject: 'raw@local',
      scopes: ['knowledge:read', 'knowledge:write', 'raw:write'],
      workspaces: ['eng'],
      actorType: 'agent',
    });

    const { client: reader } = await connectMcpClient(srv.baseUrl, readerPat.token, 'reader');
    const { client: writer } = await connectMcpClient(srv.baseUrl, writerPat.token, 'writer');
    const { client: rawWriter } = await connectMcpClient(srv.baseUrl, rawCapPat.token, 'raw-writer');

    const created = parseToolJson(
      (await writer.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/eng/security-rules.md',
          title: 'Security Rules',
          content_markdown: [
            '# Security Rules',
            '',
            '<!-- human:lock -->',
            'Never bypass OAuth PKCE S256 validation.',
            '<!-- /human:lock -->',
            '',
            'Rotate API tokens quarterly.',
          ].join('\n'),
          actor: 'writer@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create security rules page' },
        },
      })) as never,
    );
    expect(created.isError).toBe(false);

    // Reader can read allowed workspace but cannot write
    const allowedRead = parseToolJson(
      (await reader.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/eng/security-rules.md' },
      })) as never,
    );
    expect(allowedRead.isError).toBe(false);

    const deniedWrite = parseToolJson(
      (await reader.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/eng/nope.md',
          title: 'Nope',
          content_markdown: '# Nope\n',
          actor: 'reader@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Attempt unauthorized write' },
        },
      })) as never,
    );
    expect(deniedWrite.isError).toBe(true);
    expect(deniedWrite.data.code).toBe('INSUFFICIENT_SCOPE');

    // Writer cannot write outside allowed workspace
    const wrongWs = parseToolJson(
      (await writer.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/finance/payroll.md',
          title: 'Payroll',
          content_markdown: '# Payroll\n',
          actor: 'writer@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Attempt cross-workspace write' },
        },
      })) as never,
    );
    expect(wrongWs.isError).toBe(true);
    expect(wrongWs.data.code).toBe('WORKSPACE_FORBIDDEN');

    // Agent token cannot verify a page
    const verifyAttempt = await fetch(`${srv.baseUrl}/api/page/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${writerPat.token}` },
      body: JSON.stringify({ page_path: 'wiki/eng/security-rules.md' }),
    });
    expect(verifyAttempt.status).toBe(403);
    const verifyErr = (await verifyAttempt.json()) as { code: string };
    expect(verifyErr.code).toBe('POLICY_VIOLATION');

    // Modifying <!-- human:lock --> fails with HUMAN_LOCK_VIOLATION
    const lockFail = parseToolJson(
      (await writer.callTool({
        name: 'update_page',
        arguments: {
          page_path: 'wiki/eng/security-rules.md',
          expected_revision: created.data.revision,
          content_markdown: '# Security Rules\n\nRotate API tokens monthly.\n',
          actor: 'writer@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Try removing locked block' },
        },
      })) as never,
    );
    expect(lockFail.isError).toBe(true);
    expect(lockFail.data.code).toBe('HUMAN_LOCK_VIOLATION');

    // Preserving <!-- human:lock --> succeeds
    const lockOk = parseToolJson(
      (await writer.callTool({
        name: 'update_page',
        arguments: {
          page_path: 'wiki/eng/security-rules.md',
          expected_revision: created.data.revision,
          content_markdown: [
            '# Security Rules',
            '',
            '<!-- human:lock -->',
            'Never bypass OAuth PKCE S256 validation.',
            '<!-- /human:lock -->',
            '',
            'Rotate API tokens monthly.',
          ].join('\n'),
          actor: 'writer@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Tighten rotation cadence' },
        },
      })) as never,
    );
    expect(lockOk.isError).toBe(false);

    // propose_change does not mutate Git until approved
    const prop = parseToolJson(
      (await writer.callTool({
        name: 'propose_change',
        arguments: {
          operation: 'update',
          page_path: 'wiki/eng/security-rules.md',
          expected_revision: lockOk.data.revision,
          content_markdown: [
            '# Security Rules',
            '',
            '<!-- human:lock -->',
            'Never bypass OAuth PKCE S256 validation.',
            '<!-- /human:lock -->',
            '',
            'Rotate API tokens weekly.',
          ].join('\n'),
          actor: 'writer@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Propose weekly rotation' },
        },
      })) as never,
    );
    expect(prop.isError).toBe(false);
    const afterPropRead = parseToolJson(
      (await writer.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/eng/security-rules.md' },
      })) as never,
    );
    expect(afterPropRead.data.revision).toBe(lockOk.data.revision);
    expect(String(afterPropRead.data.content_markdown)).toContain('monthly');

    // capture_raw_source denied without raw:write scope and disabled by default policy
    const rawNoScope = parseToolJson(
      (await writer.callTool({
        name: 'capture_raw_source',
        arguments: {
          topic: 'Scratch note',
          workspace: 'eng',
          raw_content: 'raw transcript',
          source_client: 'cli',
          actor: 'writer@local',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Try raw capture' },
        },
      })) as never,
    );
    expect(rawNoScope.isError).toBe(true);
    expect(rawNoScope.data.code).toBe('INSUFFICIENT_SCOPE');

    const rawDisabled = parseToolJson(
      (await rawWriter.callTool({
        name: 'capture_raw_source',
        arguments: {
          topic: 'Scratch note',
          workspace: 'eng',
          raw_content: 'raw transcript',
          source_client: 'cli',
          actor: 'raw@local',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Try raw capture' },
        },
      })) as never,
    );
    expect(rawDisabled.isError).toBe(true);
    expect(rawDisabled.data.code).toBe('RAW_CAPTURE_DISABLED');
  });

  it('Pilot Test 4: restores Git repo + state.db + auth.db without index.db and recovers full state', async () => {
    const srv = await startTestServer();
    const pat = createPat(srv.instance.authStore, {
      label: 'backup-check',
      subject: 'ops@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });
    const { client, close: closeClient1 } = await connectMcpClient(srv.baseUrl, pat.token, 'backup-1');
    const adminCookie = await loginAsAdminCookie(srv.baseUrl);

    // Seed verified page, superseded page, pending proposal, and page comment
    const pVerified = parseToolJson(
      (await client.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/eng/api-contract.md',
          title: 'API Contract',
          content_markdown: '# API Contract\n\nAll endpoints return JSON errors.\n',
          actor: 'ops@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create API contract' },
        },
      })) as never,
    );
    const verifiedRes = (await (
      await fetch(`${srv.baseUrl}/api/page/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          page_path: 'wiki/eng/api-contract.md',
          expected_revision: pVerified.data.revision,
        }),
      })
    ).json()) as { revision: string };

    const pProposed = parseToolJson(
      (await client.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/eng/cache-policy.md',
          title: 'Cache Policy',
          content_markdown: '# Cache Policy\n\nCache responses for 5 minutes.\n',
          actor: 'ops@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create cache policy' },
        },
      })) as never,
    );
    await client.callTool({
      name: 'propose_change',
      arguments: {
        operation: 'update',
        page_path: 'wiki/eng/cache-policy.md',
        expected_revision: pProposed.data.revision,
        content_markdown: '# Cache Policy\n\nCache responses for 10 minutes.\n',
        actor: 'ops@local',
        client: 'cli',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Propose 10m cache TTL' },
      },
    });

    const pOld = parseToolJson(
      (await client.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/eng/legacy-auth.md',
          title: 'Legacy Auth',
          content_markdown: '# Legacy Auth\n\nUse cookie-only sessions.\n',
          actor: 'ops@local',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create legacy auth note' },
        },
      })) as never,
    );
    await client.callTool({
      name: 'link_pages',
      arguments: {
        action: 'supersede',
        source_path: 'wiki/eng/api-contract.md',
        target_path: 'wiki/eng/legacy-auth.md',
        expected_revision: verifiedRes.revision,
        target_expected_revision: pOld.data.revision,
        decision_summary: 'Superseded by API contract',
        actor: 'ops@local',
        client: 'cli',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Supersede legacy auth' },
      },
    });

    const commentRes = await fetch(`${srv.baseUrl}/api/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        page_path: 'wiki/eng/api-contract.md',
        body: 'Survives restore without index.db',
      }),
    });
    expect(commentRes.status).toBe(201);

    const beforeAuditDb = new DatabaseSync(path.join(srv.dataDir, 'state.db'));
    const beforeAuditCount = (beforeAuditDb.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }).n;
    beforeAuditDb.close();
    expect(beforeAuditCount).toBeGreaterThan(0);

    // Close client and server cleanly, then copy ONLY repo/, state.db, auth.db (deliberately omitting index.db)
    await closeClient1();
    await srv.stop();

    const restoredDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-pilot-restored-'));
    cleanups.push(async () => {
      await fs.rm(restoredDir, { recursive: true, force: true });
    });
    await fs.cp(path.join(srv.dataDir, 'repo'), path.join(restoredDir, 'repo'), { recursive: true });
    await fs.copyFile(path.join(srv.dataDir, 'state.db'), path.join(restoredDir, 'state.db'));
    await fs.copyFile(path.join(srv.dataDir, 'auth.db'), path.join(restoredDir, 'auth.db'));

    await expect(fs.access(path.join(restoredDir, 'index.db'))).rejects.toThrow();

    const restored = await startTestServer({ dataDir: restoredDir, keepDataDir: true });
    const readyRes = await fetch(`${restored.baseUrl}/ready`);
    expect(readyRes.status).toBe(200);

    // Reconnect using the original PAT preserved in auth.db
    const { client: restoredClient } = await connectMcpClient(restored.baseUrl, pat.token, 'backup-restored');

    const restoredSearch = parseToolJson(
      (await restoredClient.callTool({
        name: 'search_knowledge',
        arguments: { query: 'JSON errors' },
      })) as never,
    );
    const apiHit = (restoredSearch.data.hits as Array<Record<string, unknown>>).find(
      (h) => h.page_path === 'wiki/eng/api-contract.md',
    );
    expect(apiHit?.verification_status).toBe('verified');

    const restoredProposed = parseToolJson(
      (await restoredClient.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/eng/cache-policy.md' },
      })) as never,
    );
    expect(restoredProposed.data).toMatchObject({
      verification_status: 'pending_proposal',
      pending_proposal_count: 1,
    });

    const restoredOld = parseToolJson(
      (await restoredClient.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/eng/legacy-auth.md' },
      })) as never,
    );
    expect(restoredOld.data.superseded_by).toBe('wiki/eng/api-contract.md');

    const proposalsList = parseToolJson(
      (await restoredClient.callTool({
        name: 'list_proposals',
        arguments: { status: 'pending_review' },
      })) as never,
    );
    expect((proposalsList.data.proposals as Array<Record<string, unknown>>).length).toBe(1);

    const restoredComments = (await (
      await fetch(`${restored.baseUrl}/api/comments?path=${encodeURIComponent('wiki/eng/api-contract.md')}`, {
        headers: { authorization: `Bearer ${pat.token}` },
      })
    ).json()) as { comments: Array<{ body: string }> };
    expect(restoredComments.comments.map((c) => c.body)).toContain('Survives restore without index.db');

    const afterAuditDb = new DatabaseSync(path.join(restoredDir, 'state.db'));
    const afterAuditCount = (
      afterAuditDb.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE outcome != 'read'").get() as { n: number }
    ).n;
    const afterReadReceipts = (
      afterAuditDb.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE outcome = 'read'").get() as { n: number }
    ).n;
    afterAuditDb.close();
    expect(afterAuditCount).toBe(beforeAuditCount);
    expect(afterReadReceipts).toBe(3);
  });

  it('Voice capture (ATR-124): supports compact payloads and registers capture-voice-brainstorm prompt', async () => {
    const srv = await startTestServer();
    const pat = createPat(srv.instance.authStore, {
      label: 'voice-client',
      subject: 'voice@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });
    const { client } = await connectMcpClient(srv.baseUrl, pat.token, 'voice-client');

    const longBody = [
      '# Mobile Sync Architecture',
      '',
      'Offline-first mobile voice brainstorming must distill spoken decisions concisely into canonical Markdown pages without dumping noisy transcripts across assistant turns.',
    ].join('\n');
    const created = parseToolJson(
      (await client.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/eng/mobile-sync.md',
          title: 'Mobile Sync Architecture',
          content_markdown: longBody,
          actor: 'voice@local',
          client: 'claude-ios',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Save voice brainstorm' },
        },
      })) as never,
    );
    expect(created.isError).toBe(false);

    const compactSearch = parseToolJson(
      (await client.callTool({
        name: 'search_knowledge',
        arguments: { query: 'Offline-first mobile voice', compact: true },
      })) as never,
    );
    expect(compactSearch.isError).toBe(false);
    const hit = (compactSearch.data.hits as Array<Record<string, unknown>>)[0]!;
    expect(hit.verification_status).toBe('unverified');
    expect(hit.superseded_by).toBeNull();
    expect(hit.revision).toBe(created.data.revision);
    expect(String(hit.snippet).length).toBeLessThanOrEqual(140);
    expect(hit).not.toHaveProperty('score');
    expect(hit).not.toHaveProperty('heading_path');

    const compactRead = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/eng/mobile-sync.md', compact: true },
      })) as never,
    );
    expect(compactRead.isError).toBe(false);
    expect(compactRead.data.verification_status).toBe('unverified');
    expect(compactRead.data.superseded_by).toBeNull();
    expect(compactRead.data.revision).toBe(created.data.revision);
    expect(compactRead.data).not.toHaveProperty('backlinks');
    expect(compactRead.data).not.toHaveProperty('outgoing_links');
    expect(compactRead.data).not.toHaveProperty('frontmatter');

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain('capture-voice-brainstorm');

    const voicePrompt = await client.getPrompt({
      name: 'capture-voice-brainstorm',
      arguments: {
        topic: 'Mobile sync architecture',
        workspace: 'eng',
      },
    });
    const promptText = voicePrompt.messages[0]?.content;
    expect(promptText && 'text' in promptText ? promptText.text : '').toContain('compact: true');
    expect(promptText && 'text' in promptText ? promptText.text : '').toContain('## Follow-up Tickets');
  });
});
