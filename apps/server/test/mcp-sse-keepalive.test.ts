import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { SSE_KEEPALIVE_COMMENT, SSE_KEEPALIVE_INTERVAL_MS, withSseKeepalive } from '../src/mcp/sse-keepalive.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  while (cleanups.length) await cleanups.pop()!();
});

const decoder = new TextDecoder();

/** An SSE response whose server side the test controls. */
function serverStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  const res = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  return {
    res,
    send: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
    end: () => controller.close(),
    get cancelled() {
      return cancelled;
    },
  };
}

describe('SSE keepalive', () => {
  it('sends a comment every 35 seconds and passes server events through', async () => {
    vi.useFakeTimers();
    const upstream = serverStream();
    const onClose = vi.fn();
    const res = withSseKeepalive(upstream.res, { onClose });
    expect(SSE_KEEPALIVE_INTERVAL_MS).toBe(35_000);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();

    await vi.advanceTimersByTimeAsync(34_999);
    upstream.send('event: message\ndata: {}\n\n');
    expect(decoder.decode((await reader.read()).value)).toBe('event: message\ndata: {}\n\n');

    await vi.advanceTimersByTimeAsync(1);
    expect(decoder.decode((await reader.read()).value)).toBe(SSE_KEEPALIVE_COMMENT);
    expect(SSE_KEEPALIVE_COMMENT).toBe(': keepalive\n\n');
    await vi.advanceTimersByTimeAsync(35_000);
    expect(decoder.decode((await reader.read()).value)).toBe(SSE_KEEPALIVE_COMMENT);
    expect(onClose).not.toHaveBeenCalled();
    await reader.cancel();
  });

  it('stops its timer and closes once when the client goes away', async () => {
    vi.useFakeTimers();
    const upstream = serverStream();
    const abort = new AbortController();
    const onClose = vi.fn();
    const res = withSseKeepalive(upstream.res, { signal: abort.signal, onClose });
    const reader = res.body!.getReader();
    expect(vi.getTimerCount()).toBe(1);

    abort.abort();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect((await reader.read()).done).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(upstream.cancelled).toBe(true);
  });

  it('stops when the reader cancels the stream', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const res = withSseKeepalive(serverStream().res, { onClose });
    await res.body!.cancel();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends when the server ends its stream', async () => {
    vi.useFakeTimers();
    const upstream = serverStream();
    const onClose = vi.fn();
    const reader = withSseKeepalive(upstream.res, { onClose }).body!.getReader();
    upstream.end();
    expect((await reader.read()).done).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves other responses alone', async () => {
    const onClose = vi.fn();
    const json = new Response('{}', { headers: { 'content-type': 'application/json' } });
    expect(withSseKeepalive(json, { onClose })).toBe(json);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes at once for a request that was already aborted', async () => {
    const abort = new AbortController();
    abort.abort();
    const onClose = vi.fn();
    const reader = withSseKeepalive(serverStream().res, { signal: abort.signal, onClose }).body!.getReader();
    expect((await reader.read()).done).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('GET /mcp', () => {
  it('keeps a listening stream open with keepalives, and answers POSTs as before', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-sse-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const pat = 'dst_pat_ssekeepalive0123456789abcdef0123456789';
    const app = await createDistralApp(
      loadServerConfig({
        PORT: '0',
        HOST: '127.0.0.1',
        BASE_URL: 'http://127.0.0.1:3992',
        DATA_DIR: dataDir,
        LOCAL_ADMIN_USERNAME: 'admin',
        LOCAL_ADMIN_PASSWORD: 'sse-admin-password',
        JWT_SECRET: 'sse-keepalive-test-jwt-secret-0123',
        DISTRAL_BOOTSTRAP_PAT: pat,
      }),
      { mcpSseKeepaliveMs: 40 },
    );
    cleanups.push(() => app.close());

    const abort = new AbortController();
    const res = await app.app.request('/mcp', {
      headers: { authorization: `Bearer ${pat}`, accept: 'text/event-stream' },
      signal: abort.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(decoder.decode(first.value)).toBe(SSE_KEEPALIVE_COMMENT);
    const second = await reader.read();
    expect(decoder.decode(second.value)).toBe(SSE_KEEPALIVE_COMMENT);
    abort.abort();
    await reader.cancel().catch(() => undefined);

    const post = await app.app.request('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${pat}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      }),
    });
    expect(post.status).toBe(200);
    expect(((await post.json()) as { result: { serverInfo: unknown } }).result.serverInfo).toBeTruthy();
  });
});
