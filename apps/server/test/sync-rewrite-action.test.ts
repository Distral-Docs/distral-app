import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { AuthPrincipal } from '@distral/shared';
import { ModelAnswerError, ModelConfigError } from '../../../actions/sync-docs/lib/model.mjs';
import { runSync } from '../../../actions/sync-docs/sync-pr.mjs';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const admin: AuthPrincipal = {
  subject: 'admin@test',
  clientId: 'test',
  scopes: ['knowledge:read', 'knowledge:write', 'admin'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
  role: 'owner',
};

const PAGE = '# Retries\n\nA job is tried 3 times.\n\n<!-- distral:lock -->\nAsk Maya before you change this.\n<!-- /distral:lock -->\n';

function tempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A Distral server with pages that track src/, and a repository whose last commit changed it. */
async function fixture(pages: Record<string, string> = { retries: PAGE }) {
  let inst: DistralAppInstance | null = null;
  const server = serve({ fetch: (req) => inst!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  inst = await createDistralApp(
    loadServerConfig({
      PORT: String(port),
      HOST: '127.0.0.1',
      BASE_URL: baseUrl,
      DATA_DIR: tempDir('distral-rewrite-action-'),
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'rewrite-action-password',
      JWT_SECRET: 'rewrite-action-jwt-secret-at-least-32-chars',
    }),
  );
  const app = inst;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (app.close(), resolve()))));
  const { token } = createPat(app.authStore, { label: 'ci', subject: 'github-actions@test', scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'] });
  for (const [name, content] of Object.entries(pages)) {
    await app.knowledge.createPage(admin, {
      page_path: `wiki/default/${name}.md`,
      title: name[0]!.toUpperCase() + name.slice(1),
      page_type: 'guide',
      content_markdown: content,
      code_paths: ['acme/queue:src/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed' },
    });
  }

  const cwd = tempDir('distral-rewrite-checkout-');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (attempts: number, message: string) => {
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'src/worker.ts'), `export const MAX_ATTEMPTS = ${attempts};\n`);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const before = commit(3, 'start');
  const after = commit(5, 'Try jobs five times (#12)');
  const event = (body: object) => {
    const file = path.join(tempDir('distral-rewrite-event-'), 'event.json');
    fs.writeFileSync(file, JSON.stringify(body));
    return file;
  };
  const env = {
    INPUT_DISTRAL_URL: baseUrl,
    INPUT_DISTRAL_TOKEN: token,
    INPUT_REPO: 'acme/queue',
    INPUT_COMMIT_SHA: after,
    INPUT_MODE: 'rewrite',
    GITHUB_EVENT_PATH: event({ before, after, head_commit: { message: 'Try jobs five times (#12)\n\nDetails' } }),
  };
  const get = async (route: string) => (await fetch(`${baseUrl}${route}`, { headers: { authorization: `Bearer ${token}` } })).json() as Promise<any>;
  return { app, baseUrl, token, cwd, env, event, get };
}

/** Stands in for a model: drafts the right edit for a page that says "3 times", and approves it. */
function goodModel() {
  const model = {
    label: 'test/model',
    usage: { calls: 0, input_tokens: 0, output_tokens: 0 },
    async ask(question: { schemaName: string }) {
      model.usage.calls += 1;
      if (question.schemaName === 'edit_check') return { edits: [{ number: 1, verdict: 'supported', reason: 'It is 5.' }], missed: [] };
      return {
        verdict: 'update',
        summary: 'Jobs are now tried five times.',
        edits: [{ find: 'tried 3 times', replace: 'tried 5 times', why: 'The limit went from 3 to 5.', evidence: [{ file: 'src/worker.ts', state: 'now', quote: 'MAX_ATTEMPTS = 5' }] }],
        unsure: [],
      };
    },
  };
  return model;
}

describe('sync-docs action, mode rewrite', () => {
  it('runs as GitHub runs it: the step in action.yml, inputs as variables, a model over HTTP', async () => {
    const { env, cwd, get } = await fixture();
    const model = goodModel();
    const keys: unknown[] = [];
    const provider = http.createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      keys.push(req.headers.authorization);
      const body = JSON.parse(raw) as { response_format: { json_schema: { name: string } } };
      const answer = await model.ask({ schemaName: body.response_format.json_schema.name });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
    });
    await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => provider.close(() => resolve())));

    const actionDir = fileURLToPath(new URL('../../../actions/sync-docs', import.meta.url));
    const step = (parse(fs.readFileSync(path.join(actionDir, 'action.yml'), 'utf8')) as any).runs.steps[0];
    const inputs: Record<string, string> = {
      'distral-url': env.INPUT_DISTRAL_URL,
      'distral-token': env.INPUT_DISTRAL_TOKEN,
      repo: env.INPUT_REPO,
      'commit-sha': env.INPUT_COMMIT_SHA,
      mode: 'rewrite',
      'model-provider': 'openai-compatible',
      model: 'local-model',
      'model-api-key': 'provider-key',
      'model-base-url': `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`,
      'include-search-fallback': 'auto',
    };
    const stepEnv = Object.fromEntries(
      Object.entries(step.env as Record<string, string>).map(([name, value]) => [name, value.replace(/\$\{\{ inputs\.([\w-]+) \}\}/, (_, input: string) => inputs[input] ?? '')]),
    );
    const out = tempDir('distral-rewrite-out-');
    const run = promisify(execFile);
    const { stdout } = await run('bash', ['-c', step.run.replaceAll('${{ github.action_path }}', actionDir)], {
      cwd,
      env: {
        PATH: process.env.PATH,
        ...stepEnv,
        GITHUB_EVENT_PATH: env.GITHUB_EVENT_PATH,
        GITHUB_OUTPUT: path.join(out, 'output'),
        GITHUB_STEP_SUMMARY: path.join(out, 'summary.md'),
      },
    });

    expect(JSON.parse(stdout).actions[0]).toMatchObject({ action: 'proposed_rewrite', edits: 1 });
    expect(stdout).not.toContain('provider-key');
    expect(keys).toEqual(['Bearer provider-key', 'Bearer provider-key']);
    expect(fs.readFileSync(path.join(out, 'output'), 'utf8')).toContain('affected-count=1');
    expect(fs.readFileSync(path.join(out, 'summary.md'), 'utf8')).toContain('`openai_compatible/local-model`: 2 requests, 200 tokens in, 20 out.');
    expect((await get('/api/proposals?status=pending_review')).proposals[0].proposed_markdown).toContain('tried 5 times');
  });

  it('proposes the full page with its proof, and saves it only once a person approves', async () => {
    const { app, env, cwd, get } = await fixture();
    const model = goodModel();
    const run = await runSync(env, { cwd, model });
    expect(run.actions).toEqual([expect.objectContaining({ page_path: 'wiki/default/retries.md', action: 'proposed_rewrite', edits: 1, to_check: 0 })]);
    expect(run.step_summary).toContain('`proposed_rewrite`');

    const { proposals } = await get('/api/proposals?status=pending_review');
    expect(proposals).toHaveLength(1);
    expect(proposals[0].proposed_markdown.trim()).toBe(PAGE.replace('3 times', '5 times').trim());
    expect(proposals[0].payload.change_summary).toBe('Update for acme/queue#12 — Try jobs five times');
    expect(proposals[0].payload.sources[0]).toEqual({ type: 'pr', ref: 'acme/queue#12', title: 'Try jobs five times', url: 'https://github.com/acme/queue/pull/12' });
    const { threads } = await get(`/api/proposals/${proposals[0].id}/review`);
    expect(threads[0].body).toContain('1. The limit went from 3 to 5.\n   src/worker.ts:1  MAX_ATTEMPTS = 5');

    expect((await get('/api/page?path=wiki/default/retries.md')).content_markdown).toContain('3 times');
    await app.proposals.resolveProposal(admin, { proposal_id: proposals[0].id, action: 'approve', actor: 'admin@test', client: 'test' });
    const saved = (await get('/api/page?path=wiki/default/retries.md')).content_markdown;
    expect(saved).toContain('tried 5 times');
    expect(saved).toContain('Ask Maya before you change this.');
  });

  it('writes nothing twice, even after someone declined it', async () => {
    const { app, env, cwd, get } = await fixture();
    await runSync(env, { cwd, model: goodModel() });
    const [first] = (await get('/api/proposals?status=pending_review')).proposals;
    const again = goodModel();
    expect((await runSync(env, { cwd, model: again })).actions[0].action).toBe('skipped_duplicate_proposal');
    await app.proposals.resolveProposal(admin, { proposal_id: first.id, action: 'reject', actor: 'admin@test', client: 'test' });
    expect((await runSync(env, { cwd, model: again })).actions[0].action).toBe('skipped_duplicate_proposal');
    expect(again.usage.calls).toBe(0);
  });

  it('leaves a page alone when it is still true, and comments when only a person can tell', async () => {
    const { env, cwd, get } = await fixture();
    const answer = { verdict: 'no_change', summary: 'Still true.', edits: [], unsure: [] as object[] };
    const quiet = { ...goodModel(), ask: async () => structuredClone(answer) };
    expect((await runSync(env, { cwd, model: quiet })).actions[0].action).toBe('still_accurate');
    expect((await get('/api/comments?path=wiki/default/retries.md')).comments).toEqual([]);
    expect((await get('/api/proposals')).proposals).toEqual([]);

    answer.unsure = [{ passage: 'A job is tried 3 times.', question: 'Which limit does @maya want for paid plans?' }];
    expect((await runSync(env, { cwd, model: quiet })).actions[0].action).toBe('commented');
    const { comments } = await get('/api/comments?path=wiki/default/retries.md');
    expect(comments[0].body).toContain('No update was written for you: Which limit does');
  });

  it('never calls a page accurate when part of the change was too long to read', async () => {
    const { env, cwd, get, event } = await fixture();
    fs.writeFileSync(path.join(cwd, 'src/huge.ts'), 'export const row = 1;\n'.repeat(5000));
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'big'], { cwd });
    const { before } = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    const model = { ...goodModel(), ask: async () => ({ verdict: 'no_change', summary: 'Fine.', edits: [], unsure: [] }) };
    const run = await runSync({ ...env, GITHUB_EVENT_PATH: event({ before, after: 'x' }) }, { cwd, model });
    expect(run.actions[0].action).toBe('commented');
    expect((await get('/api/comments?path=wiki/default/retries.md')).comments[0].body).toContain('the change to src/huge.ts is too long to read');
  });

  it('falls back to a comment when the model fails, and rewrites the other pages', async () => {
    const { env, cwd, get } = await fixture({ retries: PAGE, broken: '# Broken\n\nAlso tried 3 times.\n' });
    const model = goodModel();
    const { ask } = model;
    model.ask = async (q: { schemaName: string; user?: string }) => {
      if (q.user?.includes('path="wiki/default/broken.md"')) throw new ModelAnswerError('the answer was cut off');
      return ask(q);
    };
    const { actions } = await runSync(env, { cwd, model });
    expect(actions.map((a: { page_path: string; action: string }) => [a.page_path, a.action]).sort()).toEqual([
      ['wiki/default/broken.md', 'commented'],
      ['wiki/default/retries.md', 'proposed_rewrite'],
    ]);
    expect((await get('/api/comments?path=wiki/default/broken.md')).comments[0].body).toContain('the rewrite failed');
  });

  it('stops the run on a bad key or a missing setting, and writes nothing', async () => {
    const { env, cwd, get } = await fixture();
    const denied = { ...goodModel(), ask: async () => Promise.reject(new ModelConfigError('anthropic refused the request (401).')) };
    await expect(runSync(env, { cwd, model: denied })).rejects.toThrow('401');
    await expect(runSync(env, { cwd })).rejects.toThrow('model-provider');
    expect((await get('/api/comments?path=wiki/default/retries.md')).comments).toEqual([]);
  });

  it('asks a person about the pages beyond max-pages', async () => {
    const { env, cwd } = await fixture({ one: PAGE, two: PAGE, three: PAGE });
    const { actions } = await runSync({ ...env, INPUT_MAX_PAGES: '1' }, { cwd, model: goodModel() });
    expect(actions.map((a: { action: string }) => a.action)).toEqual(['proposed_rewrite', 'commented', 'commented']);
    await expect(runSync({ ...env, INPUT_MAX_PAGES: 'all' }, { cwd, model: goodModel() })).rejects.toThrow('max-pages');
  });

  it('does nothing for an open pull request, or for a fork that gets no secrets', async () => {
    const { env, cwd, event } = await fixture();
    const pr = (merged: boolean, fork: boolean) =>
      event({ pull_request: { merged, commits: 1, changed_files: 1, head: { repo: { full_name: fork ? 'eve/queue' : 'acme/queue', fork } }, base: { repo: { full_name: 'acme/queue' } } } });
    const model = goodModel();
    expect((await runSync({ ...env, GITHUB_EVENT_PATH: pr(false, false) }, { cwd, model })).skipped).toBe('not_merged');
    expect((await runSync({ ...env, INPUT_DISTRAL_TOKEN: '', GITHUB_EVENT_PATH: pr(true, true) }, { cwd, model })).skipped).toBe('fork_without_secrets');
    expect(model.usage.calls).toBe(0);
  });

  it('keeps an edit someone makes while the proposal waits', async () => {
    const { app, env, cwd, get } = await fixture();
    await runSync(env, { cwd, model: goodModel() });
    const page = await get('/api/page?path=wiki/default/retries.md');
    await app.knowledge.updatePage(admin, {
      page_path: 'wiki/default/retries.md',
      expected_revision: page.revision,
      content_markdown: `${page.content_markdown.trimEnd()}\n\n## Dead letters\n\nThey are kept for a month.\n`,
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Add a section' },
    });
    const [proposal] = (await get('/api/proposals?status=pending_review')).proposals;
    await app.proposals.resolveProposal(admin, { proposal_id: proposal.id, action: 'approve', actor: 'admin@test', client: 'test' });
    const saved = (await get('/api/page?path=wiki/default/retries.md')).content_markdown;
    expect(saved).toContain('tried 5 times');
    expect(saved).toContain('They are kept for a month.');
  });
});

describe('propose-untracked', () => {
  it('suggests a page for a new source file no page tracks, once, and only when asked', async () => {
    const { env, cwd, event, get } = await fixture();
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
    const before = git('rev-parse', 'HEAD');
    fs.mkdirSync(path.join(cwd, 'tools'));
    for (const name of ['report_builder.py', 'report_builder.test.ts', 'notes.md']) fs.writeFileSync(path.join(cwd, 'tools', name), 'x = 1\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'Add reports (#13)');
    const after = git('rev-parse', 'HEAD');
    const GITHUB_EVENT_PATH = event({ before, after, head_commit: { message: 'Add reports (#13)' } });
    const run = (extra: object = {}) => runSync({ ...env, INPUT_MODE: 'propose', INPUT_COMMIT_SHA: after, GITHUB_EVENT_PATH, ...extra }, { cwd });
    const pages = async () => ((await get('/api/proposals')).proposals as any[]).filter((p) => p.operation === 'create');

    await run();
    expect(await pages()).toEqual([]);

    const res = await run({ INPUT_PROPOSE_UNTRACKED: 'true' });
    expect(res.actions.filter((a: any) => a.action === 'proposed_page')).toHaveLength(1);
    const [made] = await pages();
    expect(made).toMatchObject({ target_path: 'wiki/default/report-builder.md', payload: { code_paths: ['acme/queue:tools/report_builder.py'] } });

    await run({ INPUT_PROPOSE_UNTRACKED: 'true' });
    expect(await pages()).toHaveLength(1);
  });
});
