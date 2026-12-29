import { createHmac, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import {
  GitHubAppClient,
  createGitHubAppJwt,
  parseGitHubWebhookPayload,
  verifyGitHubSignature,
} from '../src/github/client.js';

const PASSWORD = 'github-app-test-password';
const WEBHOOK_SECRET = 'gh-webhook-secret-at-least-16-chars';
const { privateKey: rsaPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const RSA_PEM = rsaPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) await cleanups.pop()!();
});

function signGitHub(body: string, secret = WEBHOOK_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

async function createTestEnv(opts: {
  extraEnv?: Record<string, string>;
  mockFiles?: Array<{ path: string; status?: 'added' | 'modified' | 'removed' | 'renamed'; patch?: string }>;
  oidcVerifySyncToken?: (token: string) => Promise<{ subject: string; workspace?: string } | null>;
} = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-gh-app-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));

  const checkRuns: Array<Record<string, unknown>> = [];
  const comments: Array<{ prNumber: number; body: string; marker: string }> = [];
  const fakeClient = new GitHubAppClient({ appId: '12345', privateKeyPem: RSA_PEM });
  vi.spyOn(fakeClient, 'getPullRequestFiles').mockResolvedValue(
    opts.mockFiles ?? [
      { path: 'src/config/auth.ts', status: 'modified', patch: '@@ -1,2 +1,3 @@\n+export const SESSION_TTL = 3600;' },
      { path: 'package-lock.json', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
    ],
  );
  vi.spyOn(fakeClient, 'getCompareFiles').mockResolvedValue(
    opts.mockFiles ?? [
      { path: 'src/config/auth.ts', status: 'modified', patch: '@@ -1,2 +1,3 @@\n+export const SESSION_TTL = 3600;' },
    ],
  );
  vi.spyOn(fakeClient, 'createCheckRun').mockImplementation(async (_inst, _owner, _repo, input) => {
    checkRuns.push(input as unknown as Record<string, unknown>);
  });
  vi.spyOn(fakeClient, 'upsertPrComment').mockImplementation(async (_inst, _owner, _repo, prNumber, body, marker) => {
    comments.push({ prNumber, body, marker });
  });

  const app = await createDistralApp(
    loadServerConfig({
      PORT: '3997',
      HOST: '127.0.0.1',
      BASE_URL: 'https://docs.example.com',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: PASSWORD,
      JWT_SECRET: 'github-app-test-jwt-secret-at-least-32-chars',
      GITHUB_APP_ID: '12345',
      GITHUB_APP_PRIVATE_KEY: RSA_PEM,
      GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
      ...opts.extraEnv,
    }),
    {
      githubAppClient: fakeClient,
      ...(opts.oidcVerifySyncToken
        ? {
            oidcBridge: {
              buildAuthorizationUrl: async () => 'https://idp.example.test/auth',
              exchangeCode: async () => ({ subject: 'user-1', email: 'user@example.com' }),
              verifySyncToken: opts.oidcVerifySyncToken,
            },
          }
        : {}),
    },
  );
  cleanups.push(() => app.close());

  const adminPrincipal = {
    subject: 'admin',
    clientId: 'test',
    scopes: ['knowledge:read', 'knowledge:write', 'admin'] as Array<'knowledge:read' | 'knowledge:write' | 'admin'>,
    workspaces: ['*'],
    authType: 'pat' as const,
    actorType: 'human' as const,
  };

  await app.knowledge.createPage(adminPrincipal, {
    page_path: 'wiki/default/auth-config.md',
    title: 'Auth Configuration',
    workspace: 'default',
    page_type: 'architecture',
    content_markdown: [
      '# Auth Configuration',
      '',
      'Session TTL is configured in `src/config/auth.ts`.',
      '',
      '<!-- distral:lock -->',
      'Human-locked compliance note: do not modify.',
      '<!-- /distral:lock -->',
      '',
    ].join('\n'),
    code_paths: ['acme/api:src/config/**'],
    actor: 'admin',
    client: 'test',
    authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed auth doc' },
  });

  const postWebhook = async (event: string, payload: unknown, opts?: { delivery?: string; signature?: string }) => {
    const raw = JSON.stringify(payload);
    return app.app.request('/webhooks/github', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-github-delivery': opts?.delivery ?? `del_${Math.random().toString(36).slice(2)}`,
        'x-hub-signature-256': opts?.signature ?? signGitHub(raw),
      },
      body: raw,
    });
  };

  return { app, adminPrincipal, fakeClient, checkRuns, comments, postWebhook };
}

function prPayload(action: 'opened' | 'synchronize' | 'reopened' | 'closed', merged = false) {
  return {
    action,
    installation: { id: 777 },
    sender: { login: 'octocat' },
    repository: { full_name: 'acme/api', default_branch: 'main' },
    pull_request: {
      number: 42,
      title: 'Increase session TTL to 3600s',
      html_url: 'https://github.com/acme/api/pull/42',
      merged,
      head: { sha: 'abc1234567890' },
      base: { ref: 'main' },
    },
  };
}

function pushPayload(ref = 'refs/heads/main', after = 'def1234567890') {
  return {
    ref,
    before: '0000000000000000000000000000000000000000',
    after,
    installation: { id: 777 },
    sender: { login: 'octocat' },
    repository: { full_name: 'acme/api', default_branch: 'main' },
    head_commit: {
      message: 'chore(auth): bump session TTL\n\nDetails',
      url: 'https://github.com/acme/api/commit/def1234567890',
    },
  };
}

describe('github app crypto & parsing helpers', () => {
  it('verifies X-Hub-Signature-256 and signs RS256 App JWTs', () => {
    const body = '{"ok":true}';
    expect(verifyGitHubSignature(body, signGitHub(body), WEBHOOK_SECRET)).toBe(true);
    expect(verifyGitHubSignature(body, signGitHub(body, 'wrong-secret-value-123'), WEBHOOK_SECRET)).toBe(false);
    expect(verifyGitHubSignature('tampered', signGitHub(body), WEBHOOK_SECRET)).toBe(false);
    expect(verifyGitHubSignature(body, undefined, WEBHOOK_SECRET)).toBe(false);
    expect(verifyGitHubSignature(body, 'sha1=deadbeef', WEBHOOK_SECRET)).toBe(false);

    const jwt = createGitHubAppJwt('12345', RSA_PEM, 1_700_000_000);
    expect(jwt.split('.')).toHaveLength(3);
  });

  it('ignores non-default branches and unmerged closed PRs', () => {
    expect(parseGitHubWebhookPayload('push', pushPayload('refs/heads/feature'))).toBeNull();
    expect(parseGitHubWebhookPayload('pull_request', prPayload('closed', false))).toBeNull();
    expect(parseGitHubWebhookPayload('pull_request', prPayload('closed', true))?.kind).toBe('pull_request');
  });
});

describe('self-hosted /webhooks/github', () => {
  it('rejects invalid signatures with 401 and answers ping with pong', async () => {
    const { postWebhook } = await createTestEnv();
    const bad = await postWebhook('ping', { zen: 'hi' }, { signature: signGitHub('other') });
    expect(bad.status).toBe(401);

    const missing = await postWebhook('ping', { zen: 'hi' }, { signature: '' });
    expect(missing.status).toBe(401);

    const ping = await postWebhook('ping', { zen: 'hi' });
    expect(ping.status).toBe(200);
    expect(await ping.json()).toEqual({ ok: true, pong: true });
  });

  it('checks open PRs without mutating docs and posts check run + idempotent PR comment', async () => {
    const { app, adminPrincipal, checkRuns, comments, postWebhook } = await createTestEnv();

    const res = await postWebhook('pull_request', prPayload('opened'), { delivery: 'del-open-1' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.mode).toBe('pr_check');
    expect(json.affected).toHaveLength(1);
    expect(json.affected[0].page_path).toBe('wiki/default/auth-config.md');

    expect(checkRuns).toHaveLength(1);
    expect(checkRuns[0]!.conclusion).toBe('neutral');
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain('<!-- distral-docs-sync -->');
    expect(app.proposals.listProposals(adminPrincipal)).toHaveLength(0);
    expect(app.comments.listComments(adminPrincipal, { page_path: 'wiki/default/auth-config.md' })).toHaveLength(0);

    // Synchronize updates the same comment marker
    const syncRes = await postWebhook('pull_request', prPayload('synchronize'), { delivery: 'del-sync-2' });
    expect(syncRes.status).toBe(200);
    expect(comments).toHaveLength(2);
    expect(comments[1]!.marker).toBe('<!-- distral-docs-sync -->');
  });

  it('falls back to deterministic review comment when LLM assist is disabled', async () => {
    const { app, adminPrincipal, comments, postWebhook } = await createTestEnv();

    const res = await postWebhook('pull_request', prPayload('closed', true), { delivery: 'del-merge-1' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.mode).toBe('sync');
    expect(json.actions).toHaveLength(1);
    expect(json.actions[0].action).toBe('commented_deterministic');
    expect(comments).toHaveLength(1);

    const threads = app.comments.listComments(adminPrincipal, { page_path: 'wiki/default/auth-config.md' });
    expect(threads).toHaveLength(1);
    expect(threads[0]!.body).toContain('acme/api#42');
    expect(threads[0]!.body).toContain('src/config/auth.ts');

    // Delivery replay is deduplicated
    const replay = await postWebhook('pull_request', prPayload('closed', true), { delivery: 'del-merge-1' });
    expect(replay.status).toBe(200);
    expect((await replay.json()) as any).toMatchObject({ duplicate: true, mode: 'skipped' });
    expect(app.comments.listComments(adminPrincipal, { page_path: 'wiki/default/auth-config.md' })).toHaveLength(1);
  });

  it('stages a reviewable LLM-drafted proposal on merged PR and push', async () => {
    const { app, adminPrincipal, postWebhook } = await createTestEnv({
      extraEnv: {
        LLM_ASSIST_ENABLED: 'true',
        LLM_ASSIST_PROVIDER: 'ollama',
        LLM_ASSIST_MODEL: 'test-model',
      },
    });
    vi.spyOn(app.assist, 'draftDocUpdateFromDiff').mockResolvedValue({
      needs_update: true,
      proposed_markdown: [
        '# Auth Configuration',
        '',
        'Session TTL is 3600 seconds in `src/config/auth.ts`.',
        '',
        '<!-- distral:lock -->',
        'Human-locked compliance note: do not modify.',
        '<!-- /distral:lock -->',
        '',
      ].join('\n'),
      summary: 'Documented updated SESSION_TTL of 3600s',
      provider_metadata: app.assist.getMetadata(),
    });

    const res = await postWebhook('pull_request', prPayload('closed', true), { delivery: 'del-llm-1' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.mode).toBe('sync');
    expect(json.actions[0].action).toBe('proposed_llm_draft');
    expect(json.actions[0].proposal_id).toMatch(/^prop_/);

    const proposals = app.proposals.listProposals(adminPrincipal);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.status).toBe('pending_review');
    expect(proposals[0]!.payload.sources[0]).toMatchObject({ type: 'pr', ref: 'acme/api#42' });
  });

  it('rejects LLM drafts that alter distral:lock blocks and falls back to comment', async () => {
    const { app, adminPrincipal, postWebhook } = await createTestEnv({
      extraEnv: {
        LLM_ASSIST_ENABLED: 'true',
        LLM_ASSIST_PROVIDER: 'ollama',
        LLM_ASSIST_MODEL: 'test-model',
      },
    });
    vi.spyOn(app.assist, 'draftDocUpdateFromDiff').mockImplementationOnce(async () => {
      // Simulate draftDocUpdateFromDiff enforcing lock check: call real fetch via mock? No, test real method!
      return {
        needs_update: false,
        lock_violation: true,
        summary: 'LLM draft modified a locked block; falling back to deterministic sync',
        provider_metadata: app.assist.getMetadata(),
      };
    });

    const res = await postWebhook('push', pushPayload(), { delivery: 'del-lock-1' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.actions[0].action).toBe('commented_deterministic');
    expect(app.proposals.listProposals(adminPrincipal)).toHaveLength(0);
    const threads = app.comments.listComments(adminPrincipal, { page_path: 'wiki/default/auth-config.md' });
    expect(threads).toHaveLength(1);
  });

  it('skips cleanly when auto_sync_mode is off and ignores non-default branches', async () => {
    const { app, adminPrincipal, postWebhook } = await createTestEnv();

    const ignored = await postWebhook('push', pushPayload('refs/heads/dev'), { delivery: 'del-dev-1' });
    expect(ignored.status).toBe(200);
    expect((await ignored.json()) as any).toMatchObject({ ok: true, ignored: true });

    await app.knowledge.updateAutoSyncMode(adminPrincipal, 'off', 'admin', 'test');
    const offRes = await postWebhook('push', pushPayload('refs/heads/main'), { delivery: 'del-off-1' });
    expect(offRes.status).toBe(200);
    expect((await offRes.json()) as any).toMatchObject({ mode: 'skipped', reason: 'auto_sync_off' });
  });

  it('rejects LLM lock tampering inside LlmAssistProvider.draftDocUpdateFromDiff itself', async () => {
    const { app } = await createTestEnv({
      extraEnv: {
        LLM_ASSIST_ENABLED: 'true',
        LLM_ASSIST_PROVIDER: 'ollama',
        LLM_ASSIST_MODEL: 'test-model',
        LLM_ASSIST_BASE_URL: 'http://127.0.0.1:11434',
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              needs_update: true,
              proposed_markdown: '# Auth Configuration\n\nUpdated without lock block.\n',
              summary: 'Dropped lock block accidentally',
            }),
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const draft = await app.assist.draftDocUpdateFromDiff({
      pagePath: 'wiki/default/auth-config.md',
      pageTitle: 'Auth Configuration',
      currentMarkdown: '# Auth Configuration\n\n<!-- distral:lock -->\nkeep me\n<!-- /distral:lock -->\n',
      repo: 'acme/api',
      refLabel: 'acme/api#42',
      changedFiles: [{ path: 'src/config/auth.ts', patch: '+x=1' }],
    });
    expect(draft.needs_update).toBe(false);
    expect(draft.lock_violation).toBe(true);
  });
});

describe('POST /api/sync/github-event', () => {
  it('accepts verified OIDC sync JWTs as proposeOnly and rejects invalid tokens', async () => {
    const { app, adminPrincipal } = await createTestEnv({
      oidcVerifySyncToken: async (token) =>
        token === 'valid-sync-jwt' ? { subject: 'github-app', workspace: 'default' } : null,
    });

    const missing = await app.app.request('/api/sync/github-event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: 'push',
        repo: 'acme/api',
        files: [{ path: 'src/config/auth.ts' }],
      }),
    });
    expect(missing.status).toBe(401);

    const bad = await app.app.request('/api/sync/github-event', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-jwt' },
      body: JSON.stringify({
        event: 'push',
        repo: 'acme/api',
        files: [{ path: 'src/config/auth.ts' }],
      }),
    });
    expect(bad.status).toBe(401);

    const ok = await app.app.request('/api/sync/github-event', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer valid-sync-jwt' },
      body: JSON.stringify({
        event: 'pull_request',
        action: 'opened',
        merged: false,
        repo: 'acme/api',
        pr_number: 9,
        files: [{ path: 'src/config/auth.ts' }],
      }),
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()) as any).toMatchObject({ mode: 'pr_check', affected: [{ page_path: 'wiki/default/auth-config.md' }] });
    expect(app.proposals.listProposals(adminPrincipal)).toHaveLength(0);
  });
});
