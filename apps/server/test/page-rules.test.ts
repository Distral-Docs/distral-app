import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COMMUNITY_FEATURES, createFeatureSet, type FeatureSet } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';

const ENTERPRISE = createFeatureSet({ edition: 'enterprise', features: ['member_roles', 'advanced_permissions'] });
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(features: FeatureSet = ENTERPRISE): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-rules-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3995',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'page-rules-test-jwt-secret-0123456',
    }),
    { features },
  );
  cleanups.push(() => app.close());
  return app;
}

type Headers = Record<string, string>;

/** A signed-in person, or their agent, as a token. */
function as(app: DistralAppInstance, subject: string, role: 'viewer' | 'editor' | 'admin' | 'owner', actorType: 'human' | 'agent' = 'human'): Headers {
  if (!app.authStore.users.findBySubject(subject)) {
    app.authStore.users.create({ subject, email: `${subject}@example.com`, role, status: 'active' });
  }
  const { token } = createPat(app.authStore, {
    label: `${subject} ${actorType}`,
    subject,
    scopes: ['knowledge:read', 'knowledge:write', 'raw:write', 'admin'],
    workspaces: ['*'],
    actorType,
  });
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

async function call(app: DistralAppInstance, headers: Headers, method: string, url: string, body?: unknown) {
  const res = await app.app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString('utf8');
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // An export or an image.
  }
  return { status: res.status, text, bytes, body: json };
}

async function tool(app: DistralAppInstance, headers: Headers, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await app.app.request('/mcp', {
    method: 'POST',
    headers: { ...headers, accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return res.text();
}

const rulesFile = (app: DistralAppInstance) => path.join(app.knowledge.store.repoDir, '.distral/policies.yaml');

async function setRules(app: DistralAppInstance, yaml: string) {
  await fs.mkdir(path.dirname(rulesFile(app)), { recursive: true });
  await fs.writeFile(rulesFile(app), yaml);
}

async function createPage(app: DistralAppInstance, headers: Headers, pagePath: string, markdown: string, extra: object = {}) {
  const res = await call(app, headers, 'POST', '/api/page', {
    page_path: pagePath,
    title: pagePath.split('/').pop()!.replace('.md', ''),
    content_markdown: markdown,
    ...extra,
  });
  expect(res.status, res.text).toBe(201);
  return res.body as { page_id: string; page_path: string; revision: string };
}

const HIDE_PAY = `
version: 1
rules:
  - id: pay-is-for-admins
    effect: deny
    match: { roles: [viewer, editor], path_prefixes: [wiki/eng/pay] }
`;

/** One page of a space everyone can open, full of words that appear nowhere else. */
async function wikiWithHiddenPage(app: DistralAppInstance) {
  const owner = as(app, 'olga', 'owner');
  const uploaded = await app.app.request('/api/assets', {
    method: 'POST',
    headers: { authorization: owner.authorization! },
    body: (() => {
      const form = new FormData();
      form.append('file', new File([PNG], 'zebraquartz.png', { type: 'image/png' }));
      form.append('workspace', 'eng');
      return form;
    })(),
  });
  const asset = (await uploaded.json()) as { asset_path: string; url: string };
  const open = await createPage(app, owner, 'wiki/eng/plan.md', '# Plan\n\nShip it in spring.\n');
  const hidden = await createPage(
    app,
    owner,
    'wiki/eng/pay/zebraquartz.md',
    `# Zebraquartz\n\nZebraquartz earns 4711. See [[wiki/eng/plan.md]].\n\n![chart](${asset.url})\n\n- [ ] Raise zebraquartz\n`,
    { tags: ['zebraquartz-tag'], code_paths: ['src/zebra/**'] },
  );
  const comment = await call(app, owner, 'POST', '/api/comments', { page_path: hidden.page_path, body: 'zebraquartz comment' });
  const proposal = await call(app, owner, 'POST', '/api/proposals', {
    operation: 'update',
    page_path: hidden.page_path,
    content_markdown: '# Zebraquartz\n\nZebraquartz earns 4712.\n',
    change_summary: 'zebraquartz raise',
  });
  const gone = await createPage(app, owner, 'wiki/eng/pay/zebraquartz-old.md', '# Old zebraquartz\n\nOld zebraquartz.\n');
  const deleted = await call(app, owner, 'POST', '/api/page/delete', { page_path: gone.page_path, expected_revision: gone.revision });
  // Written while it was out in the open, then moved under the rule.
  const moved = await createPage(app, owner, 'wiki/eng/memo.md', '# Memo\n\nThe zebraquartz memo.\n');
  const move = await call(app, owner, 'POST', '/api/page/move', {
    page_path: moved.page_path,
    new_path: 'wiki/eng/pay/zebraquartz-memo.md',
    expected_revision: moved.revision,
  });
  expect([comment.status, proposal.status, deleted.status, move.status]).toEqual([201, 201, 200, 200]);
  // A copy of the wiki from when the page was there, and a link to it from a page everyone can open.
  expect((await call(app, owner, 'POST', '/api/snapshots', { id: 'v1' })).status).toBe(201);
  return { owner, asset, open, hidden, moved, deleted: deleted.body, move: move.body, comment: comment.body.comment ?? comment.body, proposal: proposal.body };
}

describe('a page hidden by a rule', () => {
  it('shows up through no way of reading the wiki', async () => {
    const app = await boot();
    const w = await wikiWithHiddenPage(app);
    await setRules(app, HIDE_PAY);
    const q = encodeURIComponent;
    const urls = [
      '/api/tree',
      '/api/tree?workspace=eng',
      '/api/schema',
      '/api/graph',
      '/api/search?q=zebraquartz',
      '/api/search?q=zebraquarts', // misspelled: a correction would give the word away
      '/api/search?q=zebraquartz&workspace=eng',
      '/api/search?q=earns&workspace=eng',
      `/api/page?path=${q(w.open.page_path)}`, // backlinks
      `/api/page?path=${q(w.hidden.page_path)}`,
      `/api/page?path=${q(w.hidden.page_path.toUpperCase().replace('WIKI', 'wiki').replace('.MD', '.md'))}`,
      `/api/page?id=${w.hidden.page_id}`,
      `/api/page/version?path=${q(w.hidden.page_path)}&revision=${w.hidden.revision}`,
      `/api/page/version?path=${q('wiki/eng/pay/zebraquartz-memo.md')}&revision=${w.moved.revision}`,
      `/api/page/actions?path=${q(w.hidden.page_path)}`,
      '/api/revisions',
      `/api/revisions?path=${q(w.hidden.page_path)}`,
      `/api/revisions/${w.hidden.revision}`,
      `/api/revisions/${w.moved.revision}`,
      `/api/revisions/${w.move.revision}`,
      `/api/revisions/${w.deleted.revision}`,
      '/api/activity',
      '/api/activity?include_reads=1',
      '/api/activity?workspace=eng',
      `/api/activity?path=${q(w.hidden.page_path)}`,
      '/api/trash',
      '/api/freshness',
      '/api/freshness?include_problems=true',
      '/api/tree?snapshot_id=v1',
      '/api/search?q=zebraquartz&snapshot_id=v1',
      `/api/page?path=${q(w.hidden.page_path)}&snapshot_id=v1`,
      `/api/page?id=${w.hidden.page_id}&snapshot_id=v1`,
      '/api/snapshots/v1/export',
      `/api/export/page?path=${q(w.hidden.page_path)}`,
      '/api/export/bundle?format=markdown',
      '/api/export/bundle?format=zip&workspace=eng',
      `/api/comments?path=${q(w.hidden.page_path)}`,
      `/api/comments/${w.comment.id}`,
      '/api/proposals',
      `/api/proposals/${w.proposal.id}/review`,
      `/api/shares?path=${q(w.hidden.page_path)}`,
      `/api/watch?path=${q(w.hidden.page_path)}`,
      '/api/watches',
      '/api/notifications',
      `/api/${w.asset.asset_path}`,
      `/api/live/pages/${w.hidden.page_id}/stream`,
      '/api/reconciliation/entities',
      '/api/reconciliation/claims?workspace=eng',
    ];
    const tools: Array<[string, Record<string, unknown>]> = [
      ['search_knowledge', { query: 'zebraquartz', include_raw: true }],
      ['read_page', { page_path: w.hidden.page_path }],
      ['read_page', { page_id: w.hidden.page_id }],
      ['read_page', { page_paths: [w.hidden.page_path, w.open.page_path] }],
      ['list_pages', {}],
      ['get_schema', {}],
      ['get_revision', { commit_sha: w.hidden.revision }],
      ['get_revision', { page_path: w.hidden.page_path }],
      ['list_freshness', {}],
      ['list_freshness', { include_problems: true }],
      ['query_ontology', {}],
      ['query_ontology', { tags: ['zebraquartz-tag'], group_by: 'page_type' }],
      ['query_ontology', { mode: 'traverse', from_page: w.hidden.page_path }],
      ['query_ontology', { mode: 'traverse', from_page: w.open.page_path, max_hops: 5 }],
      ['list_pages', { snapshot_id: 'v1' }],
      ['search_knowledge', { query: 'zebraquartz', snapshot_id: 'v1' }],
      ['read_page', { page_path: w.hidden.page_path, snapshot_id: 'v1' }],
      ['list_trash', {}],
      ['list_proposals', {}],
      ['list_comments', { page_path: w.hidden.page_path }],
      ['find_affected_pages', { files: ['src/zebra/a.ts'] }],
      ['suggest_route', { topic: 'memo about what the old chart earns' }],
      ['extract_actions', { page_path: w.hidden.page_path }],
      ['query_knowledge', { mode: 'entities' }],
      ['list_notifications', {}],
    ];
    // The caller's own words come back in some errors, so those go before looking for leaks.
    const leaks = (text: string, asked: string) => {
      const plain = decodeURIComponent(asked).toLowerCase();
      let rest = text.toLowerCase();
      for (const own of [w.hidden.page_path, 'wiki/eng/pay/zebraquartz-memo.md']) {
        if (plain.includes(own)) rest = rest.split(own).join('');
      }
      return /zebra|4711|4712|wiki\/eng\/pay/.test(rest);
    };

    const vera = as(app, 'vera', 'viewer');
    const ed = as(app, 'ed', 'editor');
    for (const who of [vera, ed, as(app, 'ed', 'editor', 'agent')]) {
      for (const url of urls) {
        const res = await call(app, who, 'GET', url);
        expect(res.status, url).not.toBe(500);
        expect({ url, leaks: leaks(res.text, url), image: res.bytes.equals(PNG) }, res.text.slice(0, 400)).toEqual({ url, leaks: false, image: false });
      }
      for (const [name, args] of tools) {
        const text = await tool(app, who, name, args);
        expect({ name, args, leaks: leaks(text, JSON.stringify(args)) }, text.slice(0, 400)).toEqual({ name, args, leaks: false });
      }
    }

    // The same calls do show it to somebody the rule isn't about, so the list above means something.
    const admin = as(app, 'ada', 'admin');
    const shown: string[] = [];
    for (const url of urls) {
      if (!url.includes('/stream') && leaks((await call(app, admin, 'GET', url)).text, url)) shown.push(url);
    }
    for (const [name, args] of tools) if (leaks(await tool(app, admin, name, args), JSON.stringify(args))) shown.push(name);
    expect(shown.length, shown.join('\n')).toBeGreaterThanOrEqual(38);
    expect((await call(app, admin, 'GET', '/api/export/bundle?format=markdown')).text).toContain('4711');
    expect((await call(app, admin, 'GET', `/api/${w.asset.asset_path}`)).bytes.equals(PNG)).toBe(true);
    // And everything else stays open to everyone.
    const tree = await call(app, vera, 'GET', '/api/tree');
    expect(tree.text).toContain('wiki/eng/plan.md');
    expect((await call(app, vera, 'GET', '/api/export/bundle?format=markdown')).text).toContain('Ship it in spring');
    expect((await call(app, vera, 'GET', '/api/search?q=spring')).body.hits).toHaveLength(1);
    expect((await call(app, vera, 'GET', `/api/revisions/${w.open.revision}`)).status).toBe(200);
  });

  it('can be changed through no way of writing either', async () => {
    const app = await boot();
    const w = await wikiWithHiddenPage(app);
    await setRules(app, HIDE_PAY);
    const ed = as(app, 'ed', 'editor');
    const writes: Array<[string, string, object]> = [
      ['PUT', '/api/page', { page_path: w.hidden.page_path, expected_revision: w.hidden.revision, title: 'x', content_markdown: '# x\n' }],
      ['POST', '/api/page', { page_path: 'wiki/eng/pay/new.md', title: 'New', content_markdown: '# New\n' }],
      ['POST', '/api/page/move', { page_path: w.hidden.page_path, new_path: 'wiki/eng/out.md', expected_revision: w.hidden.revision }],
      ['POST', '/api/page/move', { page_path: w.open.page_path, new_path: 'wiki/eng/pay/in.md', expected_revision: w.open.revision }],
      ['POST', '/api/page/delete', { page_path: w.hidden.page_path, expected_revision: w.hidden.revision }],
      ['POST', '/api/page/verify', { page_path: w.hidden.page_path }],
      ['POST', '/api/page/link', { action: 'link', source_path: w.open.page_path, target_path: w.hidden.page_path, expected_revision: w.open.revision }],
      ['POST', '/api/trash/restore', { trash_path: w.deleted.trash_path }],
      ['POST', '/api/trash/restore', { trash_path: w.deleted.trash_path, restore_to: 'wiki/eng/out.md' }],
      ['POST', '/api/comments', { page_path: w.hidden.page_path, body: 'hi' }],
      ['POST', '/api/shares', { page_path: w.hidden.page_path }],
      ['PUT', '/api/watch', { page_path: w.hidden.page_path, watching: true }],
      ['POST', `/api/proposals/${w.proposal.id}/resolve`, { action: 'approve' }],
      ['POST', `/api/proposals/${w.proposal.id}/resolve`, { action: 'reject' }],
      ['POST', '/api/proposals', { operation: 'update', page_path: w.hidden.page_path, content_markdown: '# x\n' }],
    ];
    for (const [method, url, body] of writes) {
      const res = await call(app, ed, method, url, body);
      expect({ url, body, status: res.status }, res.text).toEqual({ url, body, status: 403 });
    }
    expect((await call(app, w.owner, 'GET', `/api/page?path=${encodeURIComponent(w.hidden.page_path)}`)).body.content_markdown).toContain('4711');
  });

  it('tells nobody about it who cannot open it', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    const ed = as(app, 'ed', 'editor');
    await setRules(app, HIDE_PAY);
    const page = await createPage(app, owner, 'wiki/eng/pay/bonus.md', '# Bonus\n');
    await call(app, owner, 'POST', '/api/comments', { page_path: page.page_path, body: '@ed have a look' });
    expect(app.notifications.list(['user:ed'], { canRead: () => true })).toEqual([]);
    // One sent before the page was hidden stops showing.
    await setRules(app, 'version: 1\n');
    await call(app, owner, 'POST', '/api/comments', { page_path: page.page_path, body: '@ed have another look' });
    expect((await call(app, ed, 'GET', '/api/notifications')).body).toMatchObject({ unread_count: 1 });
    await setRules(app, HIDE_PAY);
    expect((await call(app, ed, 'GET', '/api/notifications')).body).toMatchObject({ unread_count: 0, notifications: [] });
  });
});

describe('kinds of rules', () => {
  it('can leave a page readable and only keep it from being changed', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    const page = await createPage(app, owner, 'wiki/eng/handbook.md', '# Handbook\n');
    await setRules(app, 'version: 1\nrules:\n  - { id: agents-read-only, effect: deny, access: write, match: { actor_types: [agent] } }\n');
    const agent = as(app, 'ed', 'editor', 'agent');
    const change = { page_path: page.page_path, expected_revision: page.revision, title: 'Handbook', content_markdown: '# Handbook\n\nMore.\n' };
    expect((await call(app, agent, 'GET', '/api/page?path=wiki/eng/handbook.md')).status).toBe(200);
    expect((await call(app, agent, 'PUT', '/api/page', change)).status).toBe(403);
    expect((await call(app, agent, 'POST', '/api/proposals', { operation: 'update', ...change })).status).toBe(201);
    expect((await call(app, as(app, 'ed', 'editor'), 'PUT', '/api/page', change)).status).toBe(200);
  });

  it('can go by what a page says, and by what it will say after a change', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    await createPage(app, owner, 'wiki/eng/a.md', '# A\n\nalpha\n', { tags: ['private'] });
    const open = await createPage(app, owner, 'wiki/eng/b.md', '# B\n\nbeta\n');
    await setRules(app, 'version: 1\nrules:\n  - { id: private, effect: deny, match: { roles: [editor], tags: [private] } }\n');
    const ed = as(app, 'ed', 'editor');
    expect((await call(app, ed, 'GET', '/api/search?q=alpha')).body.hits).toEqual([]);
    expect((await call(app, ed, 'GET', '/api/search?q=beta')).body.hits).toHaveLength(1);
    const change = { page_path: open.page_path, expected_revision: open.revision, title: 'B', content_markdown: '# B\n', tags: ['private'] };
    expect((await call(app, ed, 'PUT', '/api/page', change)).status).toBe(403);
  });

  it('keeps the whole wiki from being downloaded by an admin it hides a page from', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    await createPage(app, owner, 'wiki/eng/pay/b.md', '# B\n');
    expect((await call(app, owner, 'POST', '/api/snapshots', { id: 'v1' })).status).toBe(201);
    await setRules(app, HIDE_PAY.replace('[viewer, editor]', '[admin]'));
    const admin = as(app, 'ada', 'admin');
    expect((await call(app, admin, 'GET', '/api/snapshots/v1/export')).status).toBe(403);
    expect((await call(app, admin, 'GET', '/api/page?path=wiki/eng/pay/b.md&snapshot_id=v1')).status).toBe(403);
    expect((await call(app, owner, 'GET', '/api/snapshots/v1/export')).status).toBe(200);
  });

  it('can close everything but what it names', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    await createPage(app, owner, 'wiki/eng/a.md', '# A\n');
    await createPage(app, owner, 'wiki/handbook/b.md', '# B\n');
    await setRules(
      app,
      `version: 1
default_effect: deny
rules:
  - { id: admins, effect: allow, access: write, match: { roles: [owner, admin] } }
  - { id: handbook, effect: allow, match: { path_prefixes: [wiki/handbook] } }
`,
    );
    const ed = as(app, 'ed', 'editor');
    expect((await call(app, ed, 'GET', '/api/tree')).body.total_pages).toBe(1);
    expect((await call(app, ed, 'POST', '/api/page', { page_path: 'wiki/handbook/c.md', title: 'C', content_markdown: '# C\n' })).status).toBe(403);
    expect((await call(app, owner, 'GET', '/api/tree')).body.total_pages).toBeGreaterThanOrEqual(2);
  });
});

describe('a rules file that cannot be used', () => {
  it.each([
    ['a misspelled field', 'version: 1\nrules:\n  - { id: a, effect: deny, match: { path_prefix: [wiki/eng/pay] } }\n'],
    ['broken YAML', 'version: 1\nrules: [\n'],
    ['nothing in it', ''],
  ])('closes every page until it is fixed: %s', async (_name, yaml) => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    await createPage(app, owner, 'wiki/eng/a.md', '# A\n\nalpha\n');
    await setRules(app, yaml);
    for (const url of ['/api/tree', '/api/search?q=alpha', '/api/page?path=wiki/eng/a.md', '/api/export/bundle?format=markdown', '/api/graph', '/api/revisions']) {
      const res = await call(app, owner, 'GET', url);
      expect({ url, status: res.status, code: res.body?.code }).toEqual({ url, status: 503, code: 'PAGE_RULES_INVALID' });
    }
    await fs.rm(rulesFile(app));
    expect((await call(app, owner, 'GET', '/api/page?path=wiki/eng/a.md')).status).toBe(200);
  });

  it('gives Community no way to tell people apart, keeps the wiki open, and never shows what a rule hid', async () => {
    const app = await boot(COMMUNITY_FEATURES);
    const owner = as(app, 'olga', 'owner');
    await createPage(app, owner, 'wiki/eng/a.md', '# A\n');
    await createPage(app, owner, 'wiki/eng/pay/b.md', '# B\n');
    await setRules(app, HIDE_PAY);
    for (const who of [owner, as(app, 'ed', 'editor')]) {
      const tree = await call(app, who, 'GET', '/api/tree');
      expect(tree.text).toContain('wiki/eng/a.md');
      expect(tree.text).not.toContain('wiki/eng/pay');
      const res = await call(app, who, 'GET', '/api/page?path=wiki/eng/pay/b.md');
      expect(res.status).toBe(403);
      expect(res.body.message).toContain('need a Distral Enterprise license');
    }
    // A page that was open to some people only is open to nobody, not even to those people.
    await setRules(app, `version: 1
default_effect: deny
rules:
  - { id: admins, effect: allow, access: write, match: { roles: [owner, admin] } }
  - { id: one-person, effect: allow, access: write, match: { subjects: [ed] } }
  - { id: handbook, effect: allow, match: { path_prefixes: [wiki/handbook] } }
`);
    for (const who of [owner, as(app, 'ed', 'editor')]) {
      expect((await call(app, who, 'GET', '/api/page?path=wiki/eng/a.md')).status).toBe(403);
    }
    expect(app.knowledge.policy.pageRulesProblem()).toContain('.distral/policies.yaml');
  });
});

describe('docs zone, frontmatter workspace mismatches, and OpenAPI access', () => {
  it('closes workspace-wide leaks when a rule denies a reserved docs/ folder', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    const uploaded = await app.app.request('/api/assets', {
      method: 'POST',
      headers: { authorization: owner.authorization! },
      body: (() => {
        const form = new FormData();
        form.append('file', new File([PNG], 'xylospec.png', { type: 'image/png' }));
        form.append('workspace', 'default');
        return form;
      })(),
    });
    const asset = (await uploaded.json()) as { asset_path: string; url: string };
    await createPage(app, owner, 'wiki/default/welcome.md', '# Welcome\n\nPublic team overview.\n');
    const secret = await createPage(
      app,
      owner,
      'docs/specs/secret-spec.md',
      `# Xylophonemarker\n\nHidden spec details.\n\n![diagram](${asset.url})\n`,
    );
    await setRules(
      app,
      `version: 1
rules:
  - id: hide-specs
    effect: deny
    match: { roles: [viewer, editor], path_prefixes: [docs/specs] }
`,
    );

    const ed = as(app, 'ed', 'editor');
    expect((await call(app, ed, 'GET', `/api/page?path=${encodeURIComponent(secret.page_path)}`)).status).toBe(403);
    expect((await call(app, ed, 'GET', `/api/${asset.asset_path}`)).status).toBe(403);
    const activity = await call(app, ed, 'GET', '/api/activity?workspace=default');
    expect(activity.text).not.toContain('secret-spec');
    expect(activity.text).not.toContain('docs/specs');
    const search = await call(app, ed, 'GET', '/api/search?q=xylophonemarket&workspace=default');
    expect(search.body.hits).toEqual([]);
    expect(search.body.corrected_query).toBeUndefined();
    expect((await call(app, owner, 'GET', `/api/${asset.asset_path}`)).bytes.equals(PNG)).toBe(true);
    expect((await call(app, owner, 'GET', '/api/activity?workspace=default')).text).toContain('secret-spec');
    expect((await call(app, ed, 'GET', '/api/page?path=wiki/default/welcome.md')).status).toBe(200);
  });

  it('does not treat wiki/<workspace> allow rules under default_effect: deny as opening docs/', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    const uploaded = await app.app.request('/api/assets', {
      method: 'POST',
      headers: { authorization: owner.authorization! },
      body: (() => {
        const form = new FormData();
        form.append('file', new File([PNG], 'quokka.png', { type: 'image/png' }));
        form.append('workspace', 'eng');
        return form;
      })(),
    });
    const asset = (await uploaded.json()) as { asset_path: string; url: string };
    await createPage(app, owner, 'wiki/eng/plan.md', '# Plan\n\nOpen engineering plan.\n');
    await createPage(app, owner, 'docs/eng/secret.md', `# Quokkamarker\n\nHidden docs.\n\n![d](${asset.url})\n`);
    await setRules(
      app,
      `version: 1
default_effect: deny
rules:
  - id: admins
    effect: allow
    access: write
    match: { roles: [owner, admin] }
  - id: eng-wiki-only
    effect: allow
    match: { roles: [viewer, editor], path_prefixes: [wiki/eng] }
`,
    );

    const ed = as(app, 'ed', 'editor');
    expect((await call(app, ed, 'GET', '/api/page?path=wiki/eng/plan.md')).status).toBe(200);
    expect((await call(app, ed, 'GET', '/api/page?path=docs/eng/secret.md')).status).toBe(403);
    expect((await call(app, ed, 'GET', `/api/${asset.asset_path}`)).status).toBe(403);
    const activity = await call(app, ed, 'GET', '/api/activity?workspace=eng');
    expect(activity.text).not.toContain('docs/eng/secret.md');
    const search = await call(app, ed, 'GET', '/api/search?q=quokkamarket&workspace=eng');
    expect(search.body.hits).toEqual([]);
    expect(search.body.corrected_query).toBeUndefined();
    expect((await call(app, owner, 'GET', '/api/activity?workspace=eng')).text).toContain('docs/eng/secret.md');
  });

  it('catches a Git page whose frontmatter workspace differs from its denied folder', async () => {
    const app = await boot();
    const owner = as(app, 'olga', 'owner');
    await createPage(app, owner, 'wiki/eng/open.md', '# Open\n\nOpen eng page.\n');
    const misplacedPath = path.join(app.knowledge.store.repoDir, 'wiki/other/misplaced.md');
    await fs.mkdir(path.dirname(misplacedPath), { recursive: true });
    const now = new Date().toISOString();
    await fs.writeFile(
      misplacedPath,
      [
        '---',
        'id: dst_misplaced_eng',
        'title: Narwhalmisplaced',
        'workspace: eng',
        'page_type: note',
        'status: active',
        'tags: []',
        `created_at: ${now}`,
        `updated_at: ${now}`,
        'sources: []',
        'related: []',
        'supersedes: []',
        'superseded_by: null',
        'superseded_decisions: []',
        '---',
        '',
        '# Narwhalmisplaced',
        '',
        'Lives under wiki/other/ but claims workspace eng.',
        '',
      ].join('\n'),
    );
    await app.searchIndex.rebuildFromStore(app.knowledge.store);
    app.knowledge.audit.record({
      actor: 'olga',
      client: 'distral-web-ui',
      subject: 'olga',
      operation: 'update',
      workspace: 'eng',
      pageIds: ['dst_misplaced_eng'],
      pagePaths: ['wiki/other/misplaced.md'],
      sources: [],
      outcome: 'committed',
      summary: 'narwhalmisplaced update',
    });
    await setRules(
      app,
      `version: 1
rules:
  - id: hide-other
    effect: deny
    match: { roles: [viewer, editor], path_prefixes: [wiki/other] }
`,
    );

    const ed = as(app, 'ed', 'editor');
    const edActivity = await call(app, ed, 'GET', '/api/activity?workspace=eng');
    expect(edActivity.text).not.toContain('narwhalmisplaced');
    expect(edActivity.text).not.toContain('wiki/other/misplaced.md');
    const ownerActivity = await call(app, owner, 'GET', '/api/activity?workspace=eng');
    expect(ownerActivity.text).toContain('narwhalmisplaced');
  });

  it('checks GET /api/openapi/operation per spec path rather than whole workspace', async () => {
    const app = await boot();
    const specDir = path.join(app.knowledge.store.repoDir, 'docs/eng');
    await fs.mkdir(path.join(specDir, 'internal'), { recursive: true });
    await fs.writeFile(
      path.join(specDir, 'orders.yaml'),
      [
        'openapi: 3.0.3',
        'info: { title: Orders API, version: "1.0.0" }',
        'paths:',
        '  /orders:',
        '    get:',
        '      operationId: listOrders',
        '      summary: List orders',
        '      responses:',
        '        "200": { description: OK }',
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(specDir, 'internal/orders.yaml'),
      [
        'openapi: 3.0.3',
        'info: { title: Internal Orders API, version: "1.0.0" }',
        'paths:',
        '  /internal/orders:',
        '    get:',
        '      operationId: listInternalOrders',
        '      summary: List internal orders',
        '      responses:',
        '        "200": { description: OK }',
      ].join('\n'),
    );
    await setRules(
      app,
      `version: 1
rules:
  - id: hide-pay
    effect: deny
    match: { roles: [editor], path_prefixes: [wiki/eng/pay] }
  - id: hide-private-tag
    effect: deny
    match: { roles: [editor], tags: [private] }
  - id: hide-internal-specs
    effect: deny
    match: { roles: [editor], path_prefixes: [docs/eng/internal] }
`,
    );

    const ed = as(app, 'ed', 'editor');
    const okRes = await call(app, ed, 'GET', '/api/openapi/operation?spec_source=docs/eng/orders.yaml&operation_id=listOrders');
    expect(okRes.status, okRes.text).toBe(200);
    expect(okRes.body.operation_id).toBe('listOrders');
    const deniedRes = await call(app, ed, 'GET', '/api/openapi/operation?spec_source=docs/eng/internal/orders.yaml&operation_id=listInternalOrders');
    expect(deniedRes.status, deniedRes.text).toBe(403);
  });
});
