import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { Logger, requestContext } from '../src/observability/logger.js';
import { pickRequestId } from '../src/observability/http.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const PAT = 'dst_pat_observabilitytest0123456789abcdef0123456789ab';

async function boot(extra: Record<string, string> = {}): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-obs-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3998',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_PASSWORD: 'observability-password',
      JWT_SECRET: 'observability-test-jwt-secret-0123',
      DISTRAL_BOOTSTRAP_PAT: PAT,
      ...extra,
    }),
  );
  cleanups.push(() => {
    try {
      app.close();
    } catch {
      // already closed by the test
    }
  });
  return app;
}

describe('request IDs and logs', () => {
  it('echoes a sane X-Request-Id and replaces anything else', async () => {
    const app = await boot();
    const kept = await app.app.request('/health', { headers: { 'x-request-id': 'req-abc-12345' } });
    expect(kept.headers.get('x-request-id')).toBe('req-abc-12345');
    const replaced = await app.app.request('/health', { headers: { 'x-request-id': 'bad id with spaces' } });
    expect(replaced.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    const missing = await app.app.request('/nope');
    expect(missing.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(pickRequestId('short')).not.toBe('short');
  });

  it('writes one JSON object per line with the current request ID', () => {
    const lines: string[] = [];
    const log = new Logger({ format: 'json', level: 'info', write: (l) => lines.push(l) });
    requestContext.run({ requestId: 'req-in-context' }, () => log.info('hello', { a: 1 }));
    log.debug('hidden');
    log.error('boom', { err: new Error('nope') });
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0]!);
    expect(first).toMatchObject({ level: 'info', msg: 'hello', a: 1, request_id: 'req-in-context' });
    expect(JSON.parse(lines[1]!).err).toMatchObject({ name: 'Error', message: 'nope' });
  });
});

describe('/ready', () => {
  it('checks Git and every database, and says 503 when one fails', async () => {
    const app = await boot();
    const ok = await app.app.request('/ready');
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { status: string; checks: Record<string, { ok: boolean }> };
    expect(body.status).toBe('ready');
    expect(Object.keys(body.checks).sort()).toEqual(['auth_db', 'git', 'index_db', 'state_db']);

    app.authStore.close();
    const down = await app.app.request('/ready');
    expect(down.status).toBe(503);
    const downBody = (await down.json()) as { checks: Record<string, { ok: boolean; error?: string }> };
    expect(downBody.checks.auth_db).toEqual(expect.objectContaining({ ok: false, error: 'failed' }));
    expect(downBody.checks.git!.ok).toBe(true);
  });
});

describe('/metrics', () => {
  it('is off unless turned on', async () => {
    const app = await boot();
    expect((await app.app.request('/metrics')).status).toBe(404);
  });

  it('needs the token when one is set, and covers HTTP, MCP, the write lock and the index', async () => {
    const app = await boot({ METRICS_TOKEN: 'metrics-token-0123456789' });
    expect((await app.app.request('/metrics')).status).toBe(401);
    expect(
      (await app.app.request('/metrics', { headers: { authorization: 'Bearer wrong-token-0123456789' } })).status,
    ).toBe(401);

    await app.app.request('/health');
    const auth = { authorization: `Bearer ${PAT}`, 'content-type': 'application/json' };
    await app.app.request('/api/page', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ page_path: 'wiki/eng/a.md', title: 'A', content_markdown: 'Body' }),
    });
    const mcp = await app.app.request('/mcp', {
      method: 'POST',
      headers: { ...auth, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'list_freshness', arguments: {} },
      }),
    });
    expect(mcp.status).toBe(200);

    const res = await app.app.request('/metrics', { headers: { authorization: 'Bearer metrics-token-0123456789' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(text).toMatch(/distral_http_requests_total\{method="GET",route="\/health",status="200"\} 1/);
    expect(text).toMatch(/distral_http_request_duration_seconds_bucket\{.*route="\/health"/);
    expect(text).toMatch(/distral_mcp_tool_calls_total\{tool="list_freshness",outcome="ok"\} 1/);
    expect(text).toMatch(/distral_git_write_lock_wait_seconds_count [1-9]/);
    expect(text).toMatch(/distral_index_pages [1-9]/);
    expect(text).toMatch(/distral_build_info\{version="[^"]+",commit="[^"]+"\} 1/);
    expect(text).toContain('distral_process_cpu_seconds_total');
  });
});
