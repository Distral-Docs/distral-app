import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';
import { auditRecordToEvent } from '../src/events/source.js';
import { isSlackWebhookUrl, signBody, slackMessage, verifySignature } from '../src/webhooks/format.js';
import { checkWebhookUrl, isPrivateAddress, safePost } from '../src/webhooks/safe-post.js';
import { SecretBox } from '../src/webhooks/secret-box.js';

const PASSWORD = 'webhooks-test-password';
const PAGE = 'wiki/eng/runbook.md';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

/** A local HTTP receiver that records what arrives and answers with `status`. */
async function receiver(status = 200) {
  const got: Array<{ headers: http.IncomingHttpHeaders; body: string; url: string }> = [];
  const state = { status };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got.push({ headers: req.headers, body, url: req.url ?? '' });
      res.writeHead(state.status, { location: 'http://169.254.169.254/' });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`, got, state };
}

async function start(env: Record<string, string> = {}, post?: Parameters<typeof createDistralApp>[1]['webhookPost']) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-webhooks-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '3998',
      HOST: '127.0.0.1',
      BASE_URL: 'https://docs.example.com',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: PASSWORD,
      JWT_SECRET: 'webhooks-test-jwt-secret-at-least-32-characters',
      ...env,
    }),
    post ? { webhookPost: post } : {},
  );
  cleanups.push(() => app.close());
  const as = (headers: Record<string, string>) => async (method: string, url: string, body?: unknown) => {
    const res = await app.app.request(url, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const login = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const admin = as({ cookie: login.headers.get('set-cookie')!.split(';')[0]! });
  app.authStore.users.update(app.authStore.users.findBySubject('admin')!.id, { display_name: 'Maya Chen', email: 'maya@example.com' });
  app.authStore.users.create({ subject: 'bob', email: 'bob@example.com', display_name: 'Bob Ito', role: 'editor', status: 'active' });
  const { token } = createPat(app.authStore, {
    label: 'bob-browser',
    subject: 'bob',
    clientId: 'distral-web-ui',
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actorType: 'human',
  });
  const bob = as({ authorization: `Bearer ${token}` });
  return { app, admin, bob };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

/** Waits until `count` deliveries exist across all webhooks (events arrive a moment after a save), then sends. */
async function flush(app: Awaited<ReturnType<typeof start>>['app'], count: number) {
  const total = () => app.webhooks.list().reduce((n, h) => n + app.webhooks.deliveries(h.id, 500).length, 0);
  for (let i = 0; i < 100 && total() < count; i++) await new Promise((r) => setTimeout(r, 20));
  await app.webhookDispatcher.tick();
}

describe('outgoing webhooks', () => {
  it('signs page, comment and proposal events in the extension envelope, filtered by event and workspace', async () => {
    const rx = await receiver();
    const { app, admin } = await start({ WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true' });
    const made = await admin('POST', '/api/admin/webhooks', {
      name: 'Docs bot',
      kind: 'webhook',
      url: rx.url,
      events: ['page.created', 'page.updated', 'comment.created', 'proposal.created'],
      workspaces: ['eng'],
    });
    expect(made.status).toBe(201);
    const secret: string = made.json.signing_secret;
    expect(secret).toMatch(/^whsec_/);
    expect(made.json.webhook.url_hint).toMatch(/^127\.0\.0\.1:\d+\/…hook$/);
    expect(JSON.stringify(made.json.webhook)).not.toContain(rx.url);

    await admin('POST', '/api/page', { page_path: PAGE, title: 'Runbook', page_type: 'runbook', content_markdown: '# Runbook\n\nSteps.\n' });
    await admin('POST', '/api/page', { page_path: 'wiki/legal/contract.md', title: 'Contract', page_type: 'runbook', content_markdown: '# Contract\n' });
    await admin('POST', '/api/comments', { page_path: PAGE, body: 'Is step 2 still right?' });
    await flush(app, 2);

    const events = rx.got.map((g) => JSON.parse(g.body));
    expect(events.map((e) => e.type)).toEqual(['page.created', 'comment.created']);
    expect(events[0]).toMatchObject({
      api_version: 'distral.extension/v1',
      workspace: 'eng',
      actor: { subject: 'admin', client: 'distral-web-ui', type: 'human' },
      data: { page_path: PAGE, title: 'Runbook' },
    });
    expect(events[1].data.summary).toBe('Is step 2 still right?');
    for (const g of rx.got) {
      expect(verifySignature(secret, g.body, String(g.headers['distral-signature']))).toBe(true);
      expect(g.headers['distral-event-type']).toBeTruthy();
      expect(g.headers['distral-api-version']).toBe('distral.extension/v1');
    }
    expect(verifySignature('whsec_wrong', rx.got[0]!.body, String(rx.got[0]!.headers['distral-signature']))).toBe(false);

    const deliveries = await admin('GET', `/api/admin/webhooks/${made.json.webhook.id}/deliveries`);
    expect(deliveries.json.deliveries.every((d: any) => d.status === 'sent' && d.response_status === 200)).toBe(true);

    // A new secret: the old one no longer verifies.
    const rotated = await admin('POST', `/api/admin/webhooks/${made.json.webhook.id}/rotate-secret`);
    await admin('POST', `/api/admin/webhooks/${made.json.webhook.id}/test`);
    const last = rx.got.at(-1)!;
    expect(verifySignature(rotated.json.signing_secret, last.body, String(last.headers['distral-signature']))).toBe(true);
    expect(verifySignature(secret, last.body, String(last.headers['distral-signature']))).toBe(false);
  });

  it('retries failures with backoff, records them, and does not follow redirects', async () => {
    const rx = await receiver(503);
    const { app, admin } = await start({ WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true' });
    const made = await admin('POST', '/api/admin/webhooks', { name: 'Flaky', kind: 'webhook', url: rx.url, events: ['page.created'] });
    const id = made.json.webhook.id;
    await admin('POST', '/api/page', { page_path: PAGE, title: 'Runbook', page_type: 'runbook', content_markdown: '# Runbook\n' });
    await flush(app, 1);
    let d = (await admin('GET', `/api/admin/webhooks/${id}/deliveries`)).json.deliveries[0];
    expect(d).toMatchObject({ status: 'pending', attempts: 1, response_status: 503 });
    expect(new Date(d.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect((await admin('GET', '/api/admin/webhooks')).json.webhooks[0]).toMatchObject({ last_status: 'failed', failures_in_a_row: 1 });

    // A redirect is a failure, never followed.
    rx.state.status = 302;
    const redeliver = await admin('POST', `/api/admin/webhooks/${id}/deliveries/${d.id}/redeliver`);
    expect(redeliver.status).toBe(200);
    d = (await admin('GET', `/api/admin/webhooks/${id}/deliveries`)).json.deliveries[0];
    expect(d.response_status).toBe(302);
    expect(rx.got).toHaveLength(2);

    // A 404 won't fix itself: no more retries.
    rx.state.status = 404;
    app.webhooks.redeliver(d.id);
    await app.webhookDispatcher.tick();
    d = (await admin('GET', `/api/admin/webhooks/${id}/deliveries`)).json.deliveries[0];
    expect(d).toMatchObject({ status: 'failed', response_status: 404 });

    // Back to healthy: a redelivery succeeds and clears the failure count.
    rx.state.status = 200;
    await admin('POST', `/api/admin/webhooks/${id}/deliveries/${d.id}/redeliver`);
    expect((await admin('GET', '/api/admin/webhooks')).json.webhooks[0]).toMatchObject({ last_status: 'sent', failures_in_a_row: 0 });
  });

  it('switches a webhook off, and queues nothing for it', async () => {
    const rx = await receiver();
    const { app, admin } = await start({ WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true' });
    const made = await admin('POST', '/api/admin/webhooks', { name: 'Off', kind: 'webhook', url: rx.url, events: ['page.created'] });
    await admin('PATCH', `/api/admin/webhooks/${made.json.webhook.id}`, { enabled: false });
    await admin('POST', '/api/page', { page_path: PAGE, title: 'Runbook', page_type: 'runbook', content_markdown: '# Runbook\n' });
    await settle();
    await app.webhookDispatcher.tick();
    expect(rx.got).toHaveLength(0);
    expect((await admin('PATCH', `/api/admin/webhooks/${made.json.webhook.id}`, { kind: 'slack' })).status).toBe(400);
    expect((await admin('DELETE', `/api/admin/webhooks/${made.json.webhook.id}`)).json.deleted).toBe(true);
  });

  it('refuses private addresses unless allowed, and is for admins only', async () => {
    const { admin, bob } = await start();
    for (const url of ['http://example.com/hook', 'https://127.0.0.1/hook', 'https://10.1.2.3/x', 'https://localhost/x', 'https://user:pw@example.com/x', 'https://[::1]/x', 'https://metadata.google.internal/x']) {
      const res = await admin('POST', '/api/admin/webhooks', { name: 'x', kind: 'webhook', url, events: ['page.created'] });
      expect(res.status, url).toBe(400);
    }
    const slack = await admin('POST', '/api/admin/webhooks', { name: 'x', kind: 'slack', url: 'https://example.com/services/a/b/c', events: ['page.created'] });
    expect(slack.json.message).toContain('https://hooks.slack.com/services/');
    expect((await bob('GET', '/api/admin/webhooks')).status).toBe(403);
    expect((await bob('POST', '/api/admin/webhooks', { name: 'x', kind: 'webhook', url: 'https://example.com/x', events: ['page.created'] })).status).toBe(403);
  });

  it('posts a Slack message for a Slack channel, with no signing secret', async () => {
    const sent: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
    const { app, admin } = await start({}, async (url, body, headers) => {
      sent.push({ url, body: JSON.parse(body), headers });
      return { status: 200, body: 'ok' };
    });
    const slackUrl = 'https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXX';
    const made = await admin('POST', '/api/admin/webhooks', { name: '#docs', kind: 'slack', url: slackUrl, events: ['page.updated', 'proposal.created'] });
    expect(made.json.signing_secret).toBeUndefined();
    expect(made.json.webhook.url_hint).toBe('hooks.slack.com/…XXXX');
    await admin('POST', '/api/page', { page_path: PAGE, title: 'Runbook <ops>', page_type: 'runbook', content_markdown: '# Runbook\n' });
    const page = await admin('GET', `/api/page?path=${encodeURIComponent(PAGE)}`);
    await admin('PUT', '/api/page', {
      page_path: PAGE,
      title: 'Runbook <ops>',
      page_type: 'runbook',
      content_markdown: '# Runbook\n\nMore.\n',
      expected_revision: page.json.revision ?? page.json.page?.revision,
      change_summary: 'Added a step',
    });
    await flush(app, 1);
    const updated = sent.find((s) => s.body.text.includes('edited'));
    expect(updated?.url).toBe(slackUrl);
    expect(updated?.headers['distral-signature']).toBeUndefined();
    expect(updated?.body.text).toContain('Maya Chen edited Runbook <ops>');
    expect(updated?.body.blocks[0].text.text).toContain('|Runbook &lt;ops&gt;>');
    expect((await admin('POST', `/api/admin/webhooks/${made.json.webhook.id}/rotate-secret`)).status).toBe(404);
  });
});

describe('webhook pieces', () => {
  it('knows private addresses', () => {
    for (const a of [
      '10.0.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.20.1.1',
      '192.168.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '0.1.2.3',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:a9fe:a9fe',
      '::ffff:7f00:1',
      '0:0:0:0:0:ffff:7f00:1',
      '64:ff9b::127.0.0.1',
    ]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '172.32.0.1']) expect(isPrivateAddress(a), a).toBe(false);
    expect(() => checkWebhookUrl('http://192.168.1.5:8080/x', true)).not.toThrow();
    expect(() => checkWebhookUrl('https://[::ffff:169.254.169.254]/hook', true)).toThrow(/link-local|metadata/);
    expect(() => checkWebhookUrl('https://[64:ff9b::169.254.169.254]/hook', true)).toThrow(/link-local|metadata/);
  });

  it('caps oversized webhook response bodies cleanly', async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end('x'.repeat(200_000));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`;
    const res = await safePost(url, '{}', {}, { allowPrivate: true });
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(2048);
  });

  it('refuses a name that resolves to a private address', async () => {
    await expect(
      safePost('https://hooks.example.com/x', '{}', {}, { allowPrivate: false, resolve: async () => [{ address: '10.0.0.7', family: 4 }] }),
    ).rejects.toThrow(/private network/);
  });

  it('seals secrets to their row and field', () => {
    const box = new SecretBox('server-secret-that-is-long-enough-123');
    const sealed = box.encrypt('https://hooks.slack.com/services/A/B/C', 'whk_1:url');
    expect(sealed).not.toContain('slack');
    expect(box.decrypt(sealed, 'whk_1:url')).toBe('https://hooks.slack.com/services/A/B/C');
    expect(() => box.decrypt(sealed, 'whk_2:url')).toThrow();
    expect(() => new SecretBox('another-server-secret-long-enough-xx').decrypt(sealed, 'whk_1:url')).toThrow();
  });

  it('signs like extension runtime calls and rejects old timestamps', () => {
    const now = new Date('2026-12-24T00:00:00Z');
    const sig = signBody('s3cret', '{"a":1}', now);
    expect(sig).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifySignature('s3cret', '{"a":1}', sig, now)).toBe(true);
    expect(verifySignature('s3cret', '{"a":2}', sig, now)).toBe(false);
    expect(verifySignature('s3cret', '{"a":1}', sig, new Date(now.getTime() + 600_000))).toBe(false);
  });

  it('maps audit records to page events, with the old path for a move', () => {
    const base = { id: 'aud_1', timestamp: '2026-12-24T00:00:00Z', actor: 'a', client: 'claude-code', subject: 'admin', workspace: 'eng', pageIds: ['p1'], sources: [], summary: 'Moved', outcome: 'committed' as const };
    expect(auditRecordToEvent({ ...base, operation: 'move', pagePaths: ['wiki/eng/new.md', 'wiki/eng/old.md'] })).toMatchObject({
      type: 'page.moved',
      actor: { type: 'agent' },
      data: { page_path: 'wiki/eng/new.md', previous_path: 'wiki/eng/old.md', page_id: 'p1' },
    });
    expect(auditRecordToEvent({ ...base, operation: 'read', pagePaths: ['wiki/eng/new.md'] })).toBeNull();
    expect(auditRecordToEvent({ ...base, operation: 'update', outcome: 'rejected', pagePaths: ['wiki/eng/new.md'] })).toBeNull();
  });

  it('recognises Slack links and escapes Slack text', () => {
    expect(isSlackWebhookUrl('https://hooks.slack.com/services/T1/B2/abc')).toBe(true);
    expect(isSlackWebhookUrl('https://hooks.slack.com.evil.test/services/T1/B2/abc')).toBe(false);
    expect(isSlackWebhookUrl('http://hooks.slack.com/services/T1/B2/abc')).toBe(false);
    const msg = slackMessage(
      { api_version: 'distral.extension/v1', id: 'e', type: 'page.deleted', occurred_at: '', workspace: 'eng', actor: { subject: 'a', client: 'c', type: 'human' }, data: { page_path: 'wiki/eng/a-b.md' } },
      { baseUrl: 'https://d.example.com', actorName: '<@U123> Eve' },
    );
    expect(msg.blocks[0]!.text!.text).toBe('&lt;@U123&gt; Eve deleted *A b*');
  });
});

describe('paused webhooks', () => {
  it('queues and sends nothing when WEBHOOKS_PAUSED is set', async () => {
    const rx = await receiver();
    const { app, admin } = await start({ WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true', WEBHOOKS_PAUSED: 'true' });
    const made = await admin('POST', '/api/admin/webhooks', { name: 'Drill', kind: 'webhook', url: rx.url, events: ['page.created'] });
    await admin('POST', '/api/page', { page_path: PAGE, title: 'Runbook', page_type: 'runbook', content_markdown: '# Runbook\n' });
    await settle();
    expect(await app.webhookDispatcher.tick()).toBe(0);
    expect((await admin('POST', `/api/admin/webhooks/${made.json.webhook.id}/test`)).status).toBe(400);
    expect(rx.got).toHaveLength(0);
  });
});
