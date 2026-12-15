import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { BODY_LIMITS } from '../src/limits.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function makeApp(): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-limits-'));
  const instance = await createDistralApp(
    loadServerConfig({
      HOST: '127.0.0.1',
      PORT: '3333',
      BASE_URL: 'http://127.0.0.1:3333',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'test-password-123',
      JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
    }),
  );
  cleanups.push(async () => {
    instance.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return instance;
}

/** A body with no Content-Length, so the limit has to count bytes as they stream in. */
function streamedBody(totalBytes: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const n = Math.min(chunk.length, totalBytes - sent);
      controller.enqueue(chunk.subarray(0, n));
      sent += n;
    },
  });
}

describe('request body limits', () => {
  it('refuses an oversized MCP body before auth or JSON parsing', async () => {
    const { app } = await makeApp();
    const big = 'a'.repeat(BODY_LIMITS.mcp + 1);
    const res = await app.fetch(
      new Request('http://127.0.0.1:3333/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(big.length) },
        body: big,
      }),
    );
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe('payload_too_large');
  });

  it('refuses an oversized streamed body that has no Content-Length', async () => {
    const { app } = await makeApp();
    const res = await app.fetch(
      new Request('http://127.0.0.1:3333/api/pages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: streamedBody(BODY_LIMITS.api + 10),
        duplex: 'half',
      } as RequestInit),
    );
    expect(res.status).toBe(413);
  });

  it('keeps OAuth posts small but lets normal ones through', async () => {
    const { app } = await makeApp();
    const big = `grant_type=authorization_code&code=${'x'.repeat(BODY_LIMITS.oauth)}`;
    const tooBig = await app.fetch(
      new Request('http://127.0.0.1:3333/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: big,
      }),
    );
    expect(tooBig.status).toBe(413);

    const normal = await app.fetch(
      new Request('http://127.0.0.1:3333/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=authorization_code&code=nope',
      }),
    );
    // Reaches the token endpoint, which refuses the unknown client.
    expect([400, 401]).toContain(normal.status);
  });

  it('still serves an MCP request under the limit (auth is checked next)', async () => {
    const { app } = await makeApp();
    const res = await app.fetch(
      new Request('http://127.0.0.1:3333/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    );
    expect(res.status).toBe(401);
  });
});
