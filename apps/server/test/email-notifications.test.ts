import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';
import { nextDigestAt, renderNotificationEmail } from '../src/email/notifier.js';
import { MemoryTransport, createEmailTransport } from '../src/email/transport.js';

const PASSWORD = 'email-test-password';
const PAGE = 'wiki/eng/runbook.md';
const SECRET_PAGE = 'wiki/legal/contract.md';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function start(env: Record<string, string> = {}, withMemory = true) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-email-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const transport = new MemoryTransport();
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '3999',
      HOST: '127.0.0.1',
      BASE_URL: 'https://docs.example.com',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: PASSWORD,
      JWT_SECRET: 'email-test-jwt-secret-at-least-32-characters',
      ...env,
    }),
    withMemory ? { emailTransport: transport } : {},
  );
  cleanups.push(() => app.close());
  const as = (headers: Record<string, string>) => async (method: string, url: string, body?: unknown) => {
    const res = await app.app.request(url, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* html */
    }
    return { status: res.status, json, text };
  };
  const login = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const admin = as({ cookie: login.headers.get('set-cookie')!.split(';')[0]! });
  app.authStore.users.update(app.authStore.users.findBySubject('admin')!.id, { display_name: 'Maya Chen', email: 'maya@example.com' });
  const person = (subject: string, email: string | null, name: string, grants?: Array<{ workspace: string; access: 'read' | 'write' }>) => {
    const u = app.authStore.users.create({ subject, email, display_name: name, role: 'editor', status: 'active' });
    if (grants) app.authStore.users.setGrants(u.id, grants);
    const { token } = createPat(app.authStore, {
      label: `${subject}-browser`,
      subject,
      clientId: 'distral-web-ui',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'human',
    });
    return as({ authorization: `Bearer ${token}` });
  };
  const bob = person('bob', 'bob@example.com', 'Bob Ito');
  const eve = person('eve', 'eve@example.com', 'Eve Ruiz', [{ workspace: 'eng', access: 'write' }]);
  const anon = as({});
  for (const [page_path, title] of [
    [PAGE, 'Runbook'],
    [SECRET_PAGE, 'Contract'],
  ]) {
    await admin('POST', '/api/page', { page_path, title, page_type: 'runbook', content_markdown: `# ${title}\n\nText.\n` });
  }
  /** Moves every queued email to now and sends. */
  const flush = async () => {
    const queued = app.emails.due(new Date(Date.now() + 3 * 24 * 3600_000));
    app.emails.bringForward(
      queued.map((q) => q.notification_id),
      new Date(),
    );
    return app.emailNotifier.tick();
  };
  return { app, admin, bob, eve, anon, transport, flush };
}

describe('email notifications', () => {
  it('emails a mention after a short wait, in one message per person, with an unsubscribe link', async () => {
    const { admin, bob, transport, app, flush } = await start();
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob please check the steps' });
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob and the second section <b>too</b>' });

    // Not sent at once: the wait gives Bob time to see it in the app.
    expect(await app.emailNotifier.tick()).toBe(0);
    expect(app.emails.due(new Date())).toHaveLength(0);
    expect(app.emails.due(new Date(Date.now() + 3 * 60_000))).toHaveLength(2);

    expect(await flush()).toBe(1);
    expect(transport.sent).toHaveLength(1);
    const mail = transport.sent[0]!;
    expect(mail.to).toBe('bob@example.com');
    expect(mail.subject).toBe('2 new notifications in Distral');
    expect(mail.text).toContain('Maya Chen mentioned you on Runbook');
    expect(mail.text).toContain('https://docs.example.com/?page=wiki%2Feng%2Frunbook.md');
    expect(mail.html).toContain('&lt;b&gt;too&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>too</b>');
    expect(mail.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mail.headers?.['List-Unsubscribe']).toMatch(/^<https:\/\/docs\.example\.com\/api\/notifications\/unsubscribe\?r=user%3Abob&t=/);

    // Sent once only.
    expect(await flush()).toBe(0);
    // Maya wrote the comments, so nothing for her.
    expect(transport.sent.map((m) => m.to)).not.toContain('maya@example.com');
    expect((await bob('GET', '/api/notifications')).json.unread_count).toBe(2);
  });

  it('skips what was read in the app first, and what the person can no longer read', async () => {
    const { admin, bob, eve, transport, app, flush } = await start();
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob look' });
    await bob('POST', '/api/notifications/read', { all: true });
    expect(await flush()).toBe(0);
    expect(transport.sent).toHaveLength(0);

    // Eve can read eng, so she's told and queued; then her access is taken away.
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@eve look too' });
    const eveUser = app.authStore.users.findBySubject('eve')!;
    app.authStore.users.setGrants(eveUser.id, [{ workspace: 'other', access: 'read' }]);
    expect(await flush()).toBe(0);
    expect((await eve('GET', '/api/notifications')).json.notifications).toHaveLength(0);
  });

  it('lets each person choose instant, daily digest or off per kind', async () => {
    const { admin, bob, transport, app, flush } = await start({ EMAIL_DIGEST_HOUR_UTC: '7' });
    const settings = await bob('GET', '/api/notifications/preferences');
    expect(settings.json).toMatchObject({
      email_enabled: true,
      email: 'bob@example.com',
      digest_hour_utc: 7,
      prefs: { direct: 'instant', reviews: 'instant', watching: 'digest' },
    });

    // Mentions go to the digest instead.
    const changed = await bob('PUT', '/api/notifications/preferences', { direct: 'digest' });
    expect(changed.json.prefs.direct).toBe('digest');
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob digest me' });
    const queued = app.emails.due(new Date(Date.now() + 2 * 24 * 3600_000));
    expect(queued).toHaveLength(1);
    expect(new Date(queued[0]!.due_at).getUTCHours()).toBe(7);
    expect(await flush()).toBe(1);
    expect(transport.sent[0]!.html).toContain('Your daily digest');

    // Off: nothing queued, and turning off cancels what's waiting.
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob again' });
    await bob('PUT', '/api/notifications/preferences', { direct: 'off' });
    expect(await flush()).toBe(0);
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob once more' });
    expect(app.emails.due(new Date(Date.now() + 3 * 24 * 3600_000))).toHaveLength(0);

    expect((await bob('PUT', '/api/notifications/preferences', { direct: 'sometimes' })).status).toBe(400);
    expect((await bob('PUT', '/api/notifications/preferences', { sms: 'instant' })).status).toBe(400);
  });

  it('unsubscribes from the email link without signing in, and refuses a forged link', async () => {
    const { admin, bob, anon, app, flush, transport } = await start();
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob look' });
    await flush();
    const link = transport.sent[0]!.headers!['List-Unsubscribe']!.slice(1, -1);
    const url = new URL(link);
    const local = `${url.pathname}${url.search}`;

    const page = await anon('GET', local);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Stop notification emails?');
    // Asking does not change anything; only the button (POST) does.
    expect(app.emails.prefs('user:bob').direct).toBe('instant');

    const forged = await anon('POST', local.replace('user%3Abob', 'user%3Amaya'));
    expect(forged.status).toBe(400);
    expect(app.emails.prefs('user:admin').direct).toBe('instant');

    const done = await anon('POST', local);
    expect(done.status).toBe(200);
    expect(done.text).toContain('Emails stopped');
    expect((await bob('GET', '/api/notifications/preferences')).json.prefs).toEqual({ direct: 'off', reviews: 'off', watching: 'off' });

    // Other API routes still need a sign-in.
    expect((await anon('GET', '/api/notifications')).status).toBe(401);
  });

  it('sends a test email on request, and says when email is off', async () => {
    const { bob, transport } = await start();
    const res = await bob('POST', '/api/notifications/test-email');
    expect(res.json).toMatchObject({ sent: true, to: 'bob@example.com', transport: 'memory' });
    expect(transport.sent[0]!.subject).toBe('Distral email works');

    const off = await start({}, false);
    const settings = await off.bob('GET', '/api/notifications/preferences');
    expect(settings.json.email_enabled).toBe(false);
    const refused = await off.bob('POST', '/api/notifications/test-email');
    expect(refused.status).toBe(400);
    expect(refused.json.message).toMatch(/EMAIL_TRANSPORT/);
  });

  it('retries a failed send and gives up after five tries', async () => {
    const { admin, app } = await start();
    let calls = 0;
    (app.emailNotifier as any).deps.transport = {
      kind: 'memory',
      enabled: true,
      async send() {
        calls += 1;
        throw new Error('relay down');
      },
    };
    await admin('POST', '/api/comments', { page_path: PAGE, body: '@bob look' });
    for (let i = 0; i < 7; i++) {
      const queued = app.emails.due(new Date(Date.now() + 3 * 24 * 3600_000));
      app.emails.bringForward(
        queued.map((q) => q.notification_id),
        new Date(),
      );
      await app.emailNotifier.tick();
    }
    expect(calls).toBe(5);
  });
});

describe('email pieces', () => {
  it('finds the next digest time', () => {
    expect(nextDigestAt(new Date('2026-12-23T06:00:00Z'), 8).toISOString()).toBe('2026-12-23T08:00:00.000Z');
    expect(nextDigestAt(new Date('2026-12-23T09:00:00Z'), 8).toISOString()).toBe('2026-12-24T08:00:00.000Z');
  });

  it('writes .eml files with the file transport and refuses a bad address', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-outbox-'));
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    const t = createEmailTransport({ transport: 'file', from: 'Distral <n@example.com>', fileDir: dir, digestHourUtc: 8 });
    await t.send({ to: 'bob@example.com', subject: 'Hello', text: 'Hi Bob' });
    const files = await fs.readdir(dir);
    expect(files).toHaveLength(1);
    const eml = await fs.readFile(path.join(dir, files[0]!), 'utf8');
    expect(eml).toContain('To: bob@example.com');
    await expect(t.send({ to: 'bob@example.com\r\nBcc: x@example.com', subject: 'x', text: 'x' })).rejects.toThrow();
    expect(createEmailTransport({ transport: 'none', from: 'n@example.com', fileDir: dir, digestHourUtc: 8 }).enabled).toBe(false);
  });

  it('checks EMAIL_* settings', async () => {
    const base = { DATA_DIR: os.tmpdir(), LOCAL_ADMIN_USERNAME: 'a', LOCAL_ADMIN_PASSWORD: 'long-enough-password', JWT_SECRET: 'x'.repeat(40) };
    expect(loadServerConfig(base).email.transport).toBe('none');
    expect(() => loadServerConfig({ ...base, EMAIL_TRANSPORT: 'smtp' })).toThrow(/SMTP_URL/);
    expect(() => loadServerConfig({ ...base, EMAIL_TRANSPORT: 'pigeon' })).toThrow();
    const smtp = loadServerConfig({ ...base, EMAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtps://u:p@mail.example.com', EMAIL_FROM: 'Docs <docs@example.com>' });
    expect(smtp.email.smtp?.url).toBe('smtps://u:p@mail.example.com');
    expect(smtp.email.from).toBe('Docs <docs@example.com>');
  });

  it('renders one notification as its own subject', () => {
    const mail = renderNotificationEmail({
      notifications: [
        {
          id: 'n1',
          recipient: 'user:bob',
          kind: 'review_requested',
          workspace: 'eng',
          page_path: PAGE,
          thread_id: null,
          proposal_id: 'p1',
          actor: 'admin',
          actor_type: 'human',
          actor_client: null,
          excerpt: 'Please look',
          read_at: null,
          created_at: '2026-12-23T10:00:00.000Z',
        } as any,
      ],
      names: { userName: () => 'Maya Chen', clientName: () => null } as any,
      baseUrl: 'https://docs.example.com',
      unsubscribeUrl: 'https://docs.example.com/u',
      digest: false,
    });
    expect(mail.subject).toContain('Maya Chen');
    expect(mail.text).toContain('https://docs.example.com/u');
  });
});
