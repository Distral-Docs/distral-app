import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, type AuthPrincipal, type ExtensionManifestInput } from '@distral/shared';
import {
  AuditStore,
  DELIVERY_RETRY_DELAYS_MS,
  ExtensionCaller,
  ExtensionEventDispatcher,
  ExtensionRegistry,
  auditRecordToEvent,
  openStateDb,
  verifyExtensionSignature,
  type AuditEntryInput,
} from '@distral/core';

const admin: AuthPrincipal = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' };

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

interface Hit {
  url: string;
  body: any;
  signed: boolean;
}

/** Audit listeners run on a microtask; let them run before the next step. */
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

async function extensionService(getSecret: () => string | null) {
  const hits: Hit[] = [];
  let failNext = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      hits.push({ url: req.url ?? '', body: JSON.parse(raw), signed: verifyExtensionSignature(getSecret() ?? '', raw, req.headers['distral-signature'] as string) });
      if (failNext > 0) {
        failNext -= 1;
        res.statusCode = 503;
        return res.end('{}');
      }
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    hits,
    failTimes: (n: number) => {
      failNext = n;
    },
  };
}

function manifest(baseUrl: string, overrides: Partial<ExtensionManifestInput> = {}): ExtensionManifestInput {
  return {
    api_version: EXTENSION_API_VERSION,
    id: 'acme.notify',
    name: 'Notify',
    version: '1.0.0',
    description: 'Hears about changes.',
    publisher: { name: 'Acme' },
    engines: { distral: '*' },
    permissions: ['events:metadata', 'events:content'],
    runtime: { type: 'http', base_url: baseUrl },
    contributes: {
      event_handlers: [
        { name: 'notify', title: 'Notify', purpose: 'notify', events: ['page.created', 'page.moved'], endpoint: '/events' },
        { name: 'mirror', title: 'Mirror', purpose: 'sync', events: ['page.updated'], include_content: true, endpoint: '/sync' },
      ],
    },
    ...overrides,
  };
}

function entry(overrides: Partial<AuditEntryInput> = {}): AuditEntryInput {
  return {
    actor: 'atreya',
    client: 'web',
    subject: 'atreya',
    operation: 'create',
    workspace: 'eng',
    pageIds: ['pg_1'],
    pagePaths: ['wiki/eng/a.md'],
    sources: [],
    commitSha: 'abc123',
    outcome: 'committed',
    summary: 'Created a',
    ...overrides,
  };
}

async function setup(serviceSecret?: () => string | null) {
  let secret: string | null = null;
  const svc = await extensionService(serviceSecret ?? (() => secret));
  const db = openStateDb(':memory:');
  const audit = new AuditStore(db);
  audit.init();
  const registry = new ExtensionRegistry({ db, audit, distralVersion: '0.17.0', secretKeyMaterial: 'k' });
  registry.init();
  let clock = Date.parse('2026-12-23T20:00:00Z');
  const dispatcher = new ExtensionEventDispatcher({
    db,
    registry,
    caller: new ExtensionCaller({ timeoutMs: 2000 }),
    distralUrl: 'https://docs.example.com',
    readPage: async (p) => ({ title: `Title of ${p}`, markdown: `# Body of ${p}` }),
    now: () => clock,
  });
  dispatcher.init();
  dispatcher.attach(audit);
  const enable = (permissions: string[], workspaces = ['*']) => {
    secret = registry.enable(admin, 'acme.notify', { permissions, workspaces }).signing_secret ?? secret;
  };
  return {
    svc,
    audit,
    registry,
    dispatcher,
    enable,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('auditRecordToEvent', () => {
  it('maps committed page writes and ignores everything else', () => {
    const rec = (e: Partial<AuditEntryInput>) => ({ ...entry(e), id: 'aud_1', timestamp: '2026-12-23T20:00:00Z' });
    expect(auditRecordToEvent(rec({}))).toMatchObject({
      id: 'evt_1',
      type: 'page.created',
      workspace: 'eng',
      actor: { subject: 'atreya', client: 'web', type: 'human' },
      data: { page_id: 'pg_1', page_path: 'wiki/eng/a.md', commit_sha: 'abc123' },
    });
    expect(auditRecordToEvent(rec({ operation: 'move', pagePaths: ['wiki/eng/b.md', 'wiki/eng/a.md'] }))!.data).toMatchObject({
      page_path: 'wiki/eng/b.md',
      previous_path: 'wiki/eng/a.md',
    });
    expect(auditRecordToEvent(rec({ operation: 'supersede' }))!.type).toBe('page.linked');
    expect(auditRecordToEvent(rec({ subject: 'extension:acme.x', client: 'ext:acme.x' }))!.actor.type).toBe('agent');
    expect(auditRecordToEvent(rec({ subject: 'ada@example.com', client: 'distral-web-ui' }))!.actor.type).toBe('human');
    expect(auditRecordToEvent(rec({ subject: 'ada@example.com', client: 'claude-code' }))!.actor.type).toBe('agent');
    expect(auditRecordToEvent(rec({ outcome: 'rejected' }))).toBeNull();
    expect(auditRecordToEvent(rec({ operation: 'mcp:search_knowledge', outcome: 'read' }))).toBeNull();
    expect(auditRecordToEvent(rec({ operation: 'asset_upload' }))).toBeNull();
  });
});

describe('ExtensionEventDispatcher', () => {
  it('delivers signed events to handlers that asked for them, with content only when granted', async () => {
    const { svc, audit, registry, dispatcher, enable } = await setup();
    registry.install(admin, manifest(svc.baseUrl));
    enable(['events:metadata']);
    audit.record(entry());
    await flush();
    audit.record(entry({ operation: 'update' }));
    await flush();
    await dispatcher.drain();
    expect(svc.hits.map((h) => [h.url, h.body.type, h.signed])).toEqual([
      ['/events', 'page.created', true],
      ['/sync', 'page.updated', true],
    ]);
    expect(svc.hits[0]!.body.data.title).toBe('Title of wiki/eng/a.md');
    expect(svc.hits[1]!.body.data.markdown).toBeUndefined();
    expect(svc.hits[0]!.body.distral_url).toBe('https://docs.example.com');

    enable(['events:metadata', 'events:content']);
    audit.record(entry({ operation: 'update' }));
    await flush();
    await dispatcher.drain();
    expect(svc.hits.at(-1)!.body.data.markdown).toBe('# Body of wiki/eng/a.md');
    expect(dispatcher.listDeliveries('acme.notify').counts.delivered).toBe(3);
  });

  it('sends nothing without events:metadata, outside its workspaces, or about its own writes', async () => {
    const { svc, audit, registry, dispatcher, enable } = await setup();
    registry.install(admin, manifest(svc.baseUrl));
    enable([]);
    audit.record(entry());
    await flush();
    enable(['events:metadata'], ['handbook']);
    audit.record(entry());
    await flush();
    enable(['events:metadata'], ['eng']);
    audit.record(entry({ subject: 'extension:acme.notify', client: 'ext:acme.notify' }));
    await flush();
    audit.record(entry({ operation: 'delete' }));
    await flush();
    await dispatcher.drain();
    expect(svc.hits).toEqual([]);
  });

  it('retries with growing gaps and gives up after the last one', async () => {
    const { svc, audit, registry, dispatcher, enable, advance } = await setup();
    registry.install(admin, manifest(svc.baseUrl));
    enable(['events:metadata']);
    svc.failTimes(100);
    audit.record(entry());
    await flush();
    await dispatcher.drain();
    let d = dispatcher.listDeliveries('acme.notify').deliveries[0]!;
    expect(d).toMatchObject({ status: 'pending', attempts: 1, last_status: 503 });

    // Not due yet: nothing is sent.
    await dispatcher.drain();
    expect(svc.hits).toHaveLength(1);

    for (const delay of DELIVERY_RETRY_DELAYS_MS) {
      advance(delay);
      await dispatcher.drain();
    }
    d = dispatcher.listDeliveries('acme.notify').deliveries[0]!;
    expect(d.status).toBe('failed');
    expect(d.attempts).toBe(DELIVERY_RETRY_DELAYS_MS.length + 1);
    expect(svc.hits).toHaveLength(DELIVERY_RETRY_DELAYS_MS.length + 1);

    svc.failTimes(0);
    dispatcher.retry(d.id);
    await dispatcher.drain();
    expect(dispatcher.listDeliveries('acme.notify').deliveries[0]!.status).toBe('delivered');
  });

  it('recovers after a failure on the next attempt', async () => {
    const { svc, audit, registry, dispatcher, enable, advance } = await setup();
    registry.install(admin, manifest(svc.baseUrl));
    enable(['events:metadata']);
    svc.failTimes(1);
    audit.record(entry());
    await flush();
    await dispatcher.drain();
    advance(DELIVERY_RETRY_DELAYS_MS[0]);
    await dispatcher.drain();
    expect(dispatcher.listDeliveries('acme.notify').deliveries[0]).toMatchObject({ status: 'delivered', attempts: 2 });
  });

  it('skips queued deliveries when the extension is switched off before they are sent', async () => {
    const { svc, audit, registry, dispatcher, enable } = await setup();
    registry.install(admin, manifest(svc.baseUrl));
    enable(['events:metadata']);
    dispatcher.stop();
    audit.record(entry());
    await flush();
    registry.disable(admin, 'acme.notify');
    await dispatcher.drain();
    expect(svc.hits).toEqual([]);
    expect(dispatcher.listDeliveries('acme.notify').counts.skipped).toBe(1);
  });
});
