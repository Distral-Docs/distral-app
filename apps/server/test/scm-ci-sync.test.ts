import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';
import { extractConfigClaimsFromFiles } from '../src/sync/config-extractor.js';
import { GitLabClient, parseGitLabWebhookPayload, verifyGitLabToken } from '../src/sync/gitlab.js';

const PASSWORD = 'scm-ci-sync-test-password';
const GITLAB_SECRET = 'gitlab-webhook-secret-123456';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function createScmTestEnv(opts: {
  extraEnv?: Record<string, string>;
  gitlabFiles?: Array<{ path: string; status?: 'added' | 'modified' | 'removed' | 'renamed'; patch?: string }>;
} = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-scm-ci-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));

  const mrNotes: Array<{ projectId: number; mrIid: number; body: string; marker: string }> = [];
  const fakeGitLab = new GitLabClient({
    baseUrl: 'https://gitlab.internal.example',
    accessToken: 'glpat-fake-token',
  });
  const getMergeRequestFiles = vi.spyOn(fakeGitLab, 'getMergeRequestFiles').mockResolvedValue(
    opts.gitlabFiles ?? [
      {
        path: 'infra/service.yaml',
        status: 'modified',
        patch: '@@ -1,2 +1,2 @@\n-timeout: 30\n+timeout: 60\n+replicas: 3',
      },
    ],
  );
  const getCompareFiles = vi.spyOn(fakeGitLab, 'getCompareFiles').mockResolvedValue(
    opts.gitlabFiles ?? [
      {
        path: 'infra/service.yaml',
        status: 'modified',
        patch: '@@ -1,2 +1,2 @@\n-timeout: 30\n+timeout: 60',
      },
    ],
  );
  vi.spyOn(fakeGitLab, 'upsertMrNote').mockImplementation(async (projectId, mrIid, body, marker) => {
    mrNotes.push({ projectId, mrIid, body, marker });
  });

  const app = await createDistralApp(
    loadServerConfig({
      PORT: '3996',
      HOST: '127.0.0.1',
      BASE_URL: 'https://docs.example.com',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: PASSWORD,
      JWT_SECRET: 'scm-ci-sync-test-jwt-secret-at-least-32-chars',
      GITLAB_BASE_URL: 'https://gitlab.internal.example',
      GITLAB_ACCESS_TOKEN: 'glpat-fake-token',
      GITLAB_WEBHOOK_SECRET: GITLAB_SECRET,
      ...opts.extraEnv,
    }),
    { gitlabClient: fakeGitLab },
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
    page_path: 'wiki/default/auth-service.md',
    title: 'Auth Service',
    workspace: 'default',
    page_type: 'architecture',
    content_markdown: '# Auth Service\n\nAuth service runs with timeout 30s.\n',
    code_paths: ['acme/auth:infra/**'],
    actor: 'admin',
    client: 'test',
    authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed auth service' },
  });

  await app.knowledge.createPage(adminPrincipal, {
    page_path: 'wiki/default/oncall-runbook.md',
    title: 'Auth On-Call Runbook',
    workspace: 'default',
    page_type: 'runbook',
    content_markdown: '# Auth On-Call Runbook\n\nFollow Auth Service timeouts during incidents.\n',
    relations: [{ rel: 'depends_on', to: 'wiki/default/auth-service.md' }],
    actor: 'admin',
    client: 'test',
    authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed runbook linked to auth' },
  });

  const { token: ciPat } = createPat(app.authStore, {
    label: 'jenkins-ci',
    subject: 'admin',
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actorType: 'agent',
  });

  const postGitLab = async (
    eventHeader: string,
    payload: unknown,
    opts2?: { token?: string; uuid?: string },
  ) =>
    app.app.request('/webhooks/gitlab', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gitlab-event': eventHeader,
        'x-gitlab-token': opts2?.token ?? GITLAB_SECRET,
        'x-gitlab-event-uuid': opts2?.uuid ?? `gl_${Math.random().toString(36).slice(2)}`,
      },
      body: JSON.stringify(payload),
    });

  return { app, adminPrincipal, ciPat, mrNotes, getMergeRequestFiles, getCompareFiles, postGitLab };
}

function gitlabMrPayload(action: 'open' | 'update' | 'reopen' | 'merge' | 'close', state = 'opened') {
  return {
    user: { username: 'alice' },
    project: { id: 101, path_with_namespace: 'acme/auth', default_branch: 'main' },
    object_attributes: {
      iid: 7,
      action,
      state,
      title: 'Raise auth timeout to 60s',
      url: 'https://gitlab.internal.example/acme/auth/-/merge_requests/7',
      target_branch: 'main',
      last_commit: { id: 'deadbeef1234' },
    },
  };
}

function gitlabPushPayload(ref = 'refs/heads/main', after = 'cafebabe5678') {
  return {
    ref,
    before: '0000000000000000000000000000000000000000',
    after,
    user_username: 'bob',
    project: { id: 101, path_with_namespace: 'acme/auth', default_branch: 'main' },
    commits: [
      {
        message: 'chore: adjust timeout\n',
        url: `https://gitlab.internal.example/acme/auth/-/commit/${after}`,
      },
    ],
  };
}

describe('extractConfigClaimsFromFiles', () => {
  it('extracts non-secret operational claims and redacts secrets', () => {
    const claims = extractConfigClaimsFromFiles([
      {
        path: '.env.production',
        patch: [
          '+APP_TIMEOUT=60',
          '+API_SECRET=super-secret-value',
          '+JWT_SECRET=another-secret',
          '+DB_PASSWORD=pw',
          '+GITHUB_TOKEN=ghp_123456',
          '+CUSTOM_KEY=glpat-secret',
        ].join('\n'),
      },
      {
        path: 'package.json',
        patch: '+"version": "1.2.3"\n+"node": ">=22.5.0"',
      },
      {
        path: 'Dockerfile',
        patch: '+FROM node:24-slim',
      },
      {
        path: 'wrangler.jsonc',
        patch: '+"compatibility_date": "2026-12-25"',
      },
      {
        path: 'infra/service.yaml',
        patch: '+timeout: 45\n+replicas: 4\n+api_key: nope',
      },
    ]);

    const byPred = new Map(claims.map((c) => [c.predicate, c.value]));
    expect(byPred.get('env_app_timeout')).toBe(60);
    expect(byPred.has('env_api_secret')).toBe(false);
    expect(byPred.has('env_jwt_secret')).toBe(false);
    expect(byPred.has('env_db_password')).toBe(false);
    expect(byPred.has('env_github_token')).toBe(false);
    expect(byPred.has('env_custom_key')).toBe(false);
    expect(byPred.get('package_version')).toBe('1.2.3');
    expect(byPred.get('node_engine_version')).toBe('>=22.5.0');
    expect(byPred.get('docker_base_image')).toBe('node:24-slim');
    expect(byPred.get('wrangler_compatibility_date')).toBe('2026-12-25');
    expect(byPred.get('config_timeout')).toBe(45);
    expect(byPred.get('config_replicas')).toBe(4);
    expect(byPred.has('config_api_key')).toBe(false);
  });
});

describe('GitLab webhook sync (/webhooks/gitlab)', () => {
  it('validates tokens and ignores non-default branches and closed unmerged MRs', async () => {
    expect(verifyGitLabToken(GITLAB_SECRET, GITLAB_SECRET)).toBe(true);
    expect(verifyGitLabToken('wrong', GITLAB_SECRET)).toBe(false);
    expect(parseGitLabWebhookPayload('Push Hook', gitlabPushPayload('refs/heads/feature'))).toBeNull();
    expect(parseGitLabWebhookPayload('Merge Request Hook', gitlabMrPayload('close', 'closed'))).toBeNull();

    const { postGitLab } = await createScmTestEnv();
    expect((await postGitLab('Merge Request Hook', gitlabMrPayload('open'), { token: 'bad' })).status).toBe(401);
    expect((await postGitLab('Push Hook', gitlabPushPayload('refs/heads/dev'))).status).toBe(200);
    const ignored = (await (await postGitLab('Merge Request Hook', gitlabMrPayload('close', 'closed'))).json()) as any;
    expect(ignored).toMatchObject({ ok: true, ignored: true });
  });

  it('matches direct code_paths plus 1-hop ontology relation on open MR and posts idempotent note', async () => {
    const { app, adminPrincipal, mrNotes, postGitLab } = await createScmTestEnv();

    const res = await postGitLab('Merge Request Hook', gitlabMrPayload('open'), { uuid: 'gl-open-1' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.mode).toBe('pr_check');
    expect(json.affected.map((p: any) => p.page_path)).toEqual([
      'wiki/default/auth-service.md',
      'wiki/default/oncall-runbook.md',
    ]);
    expect(json.affected[1]).toMatchObject({
      matched_by: 'ontology_relation',
      relation: 'depends_on',
      via_page: 'wiki/default/auth-service.md',
    });

    expect(mrNotes).toHaveLength(1);
    expect(mrNotes[0]!.body).toContain('depends_on');
    expect(mrNotes[0]!.body).toContain('wiki/default/auth-service.md');
    expect(app.proposals.listProposals(adminPrincipal)).toHaveLength(0);
  });

  it('reconciles config claims across pushes, detects contradiction, passes ontology context to LLM, and deduplicates', async () => {
    const { app, adminPrincipal, getCompareFiles, postGitLab } = await createScmTestEnv({
      extraEnv: {
        LLM_ASSIST_ENABLED: 'true',
        LLM_ASSIST_PROVIDER: 'ollama',
        LLM_ASSIST_MODEL: 'test-model',
      },
    });
    const draftSpy = vi.spyOn(app.assist, 'draftDocUpdateFromDiff').mockResolvedValue({
      needs_update: true,
      proposed_markdown: '# Auth Service\n\nAuth service runs with timeout 60s.\n',
      summary: 'Reconciled timeout to 60s',
      provider_metadata: app.assist.getMetadata(),
    });

    // First push sets config_timeout = 30
    getCompareFiles.mockResolvedValueOnce([
      { path: 'infra/service.yaml', status: 'modified', patch: '+timeout: 30' },
    ]);
    const push1 = await postGitLab('Push Hook', gitlabPushPayload('refs/heads/main', '1111aaaa'), { uuid: 'gl-push-1' });
    expect(push1.status).toBe(200);
    const json1 = (await push1.json()) as any;
    expect(json1.reconciliation.claims_count).toBeGreaterThanOrEqual(1);
    expect(json1.reconciliation.conflict_ids).toHaveLength(0);

    // Second push sets config_timeout = 60 -> contradiction detected by ReconciliationPipeline
    getCompareFiles.mockResolvedValueOnce([
      { path: 'infra/service.yaml', status: 'modified', patch: '+timeout: 60' },
    ]);
    const push2 = await postGitLab('Push Hook', gitlabPushPayload('refs/heads/main', '2222bbbb'), { uuid: 'gl-push-2' });
    expect(push2.status).toBe(200);
    const json2 = (await push2.json()) as any;
    expect(json2.reconciliation.conflict_ids.length).toBeGreaterThanOrEqual(1);

    const authDraftCall = draftSpy.mock.calls.find((c) => c[0].pagePath === 'wiki/default/auth-service.md' && c[0].ontologyContext?.detectedConflicts?.length);
    expect(authDraftCall).toBeDefined();
    const runbookDraftCall = draftSpy.mock.calls.find((c) => c[0].pagePath === 'wiki/default/oncall-runbook.md');
    expect(runbookDraftCall?.[0].ontologyContext?.viaOntologyRelation).toEqual({
      relation: 'depends_on',
      viaPage: 'wiki/default/auth-service.md',
    });

    expect(app.proposals.listProposals(adminPrincipal).length).toBeGreaterThanOrEqual(1);

    // Duplicate delivery UUID skipped
    const dup = await postGitLab('Push Hook', gitlabPushPayload('refs/heads/main', '2222bbbb'), { uuid: 'gl-push-2' });
    expect((await dup.json()) as any).toMatchObject({ duplicate: true, mode: 'skipped' });
  });
});

describe('Jenkins / CI sync (/api/sync/ci-event & /api/sync/change-event)', () => {
  it('requires authentication on /api/sync/ci-event', async () => {
    const { app } = await createScmTestEnv();
    const res = await app.app.request('/api/sync/ci-event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        repo: 'acme/auth',
        ci: { pipeline_name: 'deploy-prod', status: 'success', environment: 'production', version: 'v2.1.0' },
      }),
    });
    expect(res.status).toBe(401);
  });

  it('ingests pure Jenkins deploy facts with empty files[] and reconciles subsequent deploy claims', async () => {
    const { app, ciPat } = await createScmTestEnv();

    const deploy1 = await app.app.request('/api/sync/ci-event', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ciPat}` },
      body: JSON.stringify({
        provider: 'jenkins',
        repo: 'acme/auth',
        ci: {
          pipeline_name: 'deploy-prod',
          build_number: '142',
          build_url: 'https://jenkins.internal.example/job/deploy-prod/142',
          status: 'success',
          environment: 'production',
          version: 'v2.1.0',
          entity_name: 'Auth Service',
        },
      }),
    });
    expect(deploy1.status).toBe(200);
    const json1 = (await deploy1.json()) as any;
    expect(json1.mode).toBe('sync');
    expect(json1.reconciliation.claims_count).toBeGreaterThanOrEqual(2);
    expect(json1.reconciliation.observation_id).toBeTruthy();

    const deploy2 = await app.app.request('/api/sync/ci-event', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ciPat}` },
      body: JSON.stringify({
        provider: 'jenkins',
        repo: 'acme/auth',
        files: [{ path: 'infra/service.yaml', status: 'modified', patch: '+timeout: 90' }],
        ci: {
          pipeline_name: 'deploy-prod',
          build_number: '143',
          status: 'success',
          environment: 'production',
          version: 'v2.2.0',
          entity_name: 'Auth Service',
          claims: [{ entity: 'Auth Service', predicate: 'active_region', value: 'us-central1' }],
        },
      }),
    });
    expect(deploy2.status).toBe(200);
    const json2 = (await deploy2.json()) as any;
    expect(json2.affected.map((p: any) => p.page_path)).toEqual([
      'wiki/default/auth-service.md',
      'wiki/default/oncall-runbook.md',
    ]);
    expect(json2.reconciliation.claims_count).toBeGreaterThanOrEqual(3);
    expect(json2.actions.length).toBeGreaterThanOrEqual(1);
  });

  it('accepts provider-neutral /api/sync/change-event with PAT auth', async () => {
    const { app, ciPat } = await createScmTestEnv();
    const res = await app.app.request('/api/sync/change-event', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ciPat}` },
      body: JSON.stringify({
        provider: 'gitlab',
        event: 'merge_request',
        merged: false,
        repo: 'acme/auth',
        pr_number: 19,
        files: [{ path: 'infra/service.yaml', status: 'modified' }],
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.mode).toBe('pr_check');
    expect(json.pr_comment_markdown).toContain('acme/auth!19');
    expect(json.pr_comment_markdown).toContain('depends_on');
  });
});
