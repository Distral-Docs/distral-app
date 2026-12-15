import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function start() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-graph-test-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let inst: DistralAppInstance | null = null;
  const server = serve({ fetch: (req) => inst!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  inst = await createDistralApp(
    loadServerConfig({
      PORT: String(port),
      HOST: '127.0.0.1',
      BASE_URL: baseUrl,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'graph-test-password',
      JWT_SECRET: 'graph-test-jwt-secret-must-be-32-chars!',
      WEB_DIST_DIR: path.resolve(process.cwd(), 'apps/web/dist'),
    }),
  );
  const instance = inst;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (instance.close(), resolve()))));
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'graph-test-password' }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const headers = { cookie, 'content-type': 'application/json' };
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { baseUrl, call };
}

describe('web API: schema, live validation, typed writes and graph', () => {
  it('needs a signed-in session', async () => {
    const { baseUrl } = await start();
    expect((await fetch(`${baseUrl}/api/schema`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/graph`)).status).toBe(401);
  });

  it('round-trips typed properties and relations through the web editor API', async () => {
    const { call } = await start();
    const schema = await call('GET', '/api/schema');
    expect(schema.status).toBe(200);
    expect(Object.keys(schema.json.ontology.relations)).toContain('implements');

    const decision = await call('POST', '/api/page', {
      page_path: 'wiki/default/auth.md',
      title: 'Auth',
      page_type: 'decision',
      properties: { decision_status: 'accepted', decided_on: '2026-12-15' },
      content_markdown: '## Decision\n\nOAuth.',
    });
    expect(decision.status).toBe(201);

    const bad = await call('POST', '/api/page/validate', {
      page_type: 'spec',
      properties: { spec_status: 'shipped' },
      relations: [{ rel: 'implements', to: 'wiki/default/nope.md' }],
    });
    expect(bad.status).toBe(200);
    expect(bad.json.issues.map((i: { field: string }) => i.field).sort()).toEqual(['properties.spec_status', 'relations[0].to']);

    const rejected = await call('POST', '/api/page', {
      page_path: 'wiki/default/spec.md',
      title: 'Spec',
      page_type: 'spec',
      properties: { spec_status: 'shipped' },
      content_markdown: 'x',
    });
    expect(rejected.status).toBe(422);
    expect(rejected.json.code).toBe('ONTOLOGY_VIOLATION');

    const spec = await call('POST', '/api/page', {
      page_path: 'wiki/default/spec.md',
      title: 'Spec',
      page_type: 'spec',
      properties: { spec_status: 'draft' },
      relations: [{ rel: 'implements', to: 'wiki/default/auth.md' }],
      content_markdown: 'x',
    });
    expect(spec.status).toBe(201);

    const read = await call('GET', '/api/page?path=wiki/default/spec.md');
    expect(read.json.frontmatter.relations).toEqual([{ rel: 'implements', to: 'wiki/default/auth.md' }]);

    const updated = await call('PUT', '/api/page', {
      page_path: 'wiki/default/spec.md',
      expected_revision: read.json.revision,
      properties: { spec_status: 'review' },
      relations: [],
      content_markdown: 'x',
    });
    expect(updated.status).toBe(200);

    const graphAfter = await call('GET', '/api/graph');
    expect(graphAfter.json.nodes.length).toBeGreaterThanOrEqual(2);
    expect(graphAfter.json.edges.filter((e: { kind: string }) => e.kind === 'relation')).toEqual([]);
  });
});
