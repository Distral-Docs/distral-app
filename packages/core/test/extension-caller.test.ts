import http from 'node:http';
import type dns from 'node:dns';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_HEADERS } from '@distral/shared';
import {
  ExtensionCaller,
  isPrivateAddress,
  signExtensionPayload,
  verifyExtensionSignature,
} from '@distral/core';

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const fakeLookup = (address: string) =>
  ((_host: string, _opts: unknown, cb: (err: Error | null, addrs: dns.LookupAddress[]) => void) =>
    cb(null, [{ address, family: address.includes(':') ? 6 : 4 }])) as unknown as typeof dns.lookup;

describe('extension request signatures', () => {
  it('verifies its own signatures and refuses tampering, other secrets and stale times', () => {
    const now = 1_800_000_000;
    const header = signExtensionPayload('s3cret', '{"a":1}', now);
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifyExtensionSignature('s3cret', '{"a":1}', header, now)).toBe(true);
    expect(verifyExtensionSignature('s3cret', '{"a":2}', header, now)).toBe(false);
    expect(verifyExtensionSignature('other', '{"a":1}', header, now)).toBe(false);
    expect(verifyExtensionSignature('s3cret', '{"a":1}', header, now + 301)).toBe(false);
    expect(verifyExtensionSignature('s3cret', '{"a":1}', 't=x,v1=y', now)).toBe(false);
    expect(verifyExtensionSignature('s3cret', '{"a":1}', null, now)).toBe(false);
  });
});

describe('ExtensionCaller', () => {
  it('posts signed JSON with Distral headers and returns the JSON answer', async () => {
    let seen: { headers: http.IncomingHttpHeaders; body: string; url: string } | null = null;
    const base = await listen(async (req, res) => {
      seen = { headers: req.headers, body: await readBody(req), url: req.url ?? '' };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    const caller = new ExtensionCaller();
    const res = await caller.post({
      extensionId: 'acme.x',
      baseUrl: `${base}/ext/`,
      endpoint: '/tools/run',
      secret: 'sec',
      payload: { hello: 'world' },
      requestId: 'req_1',
    });
    expect(res.body).toEqual({ ok: true });
    expect(seen!.url).toBe('/ext/tools/run');
    expect(seen!.headers[EXTENSION_HEADERS.extensionId]).toBe('acme.x');
    expect(seen!.headers[EXTENSION_HEADERS.requestId]).toBe('req_1');
    expect(verifyExtensionSignature('sec', seen!.body, seen!.headers[EXTENSION_HEADERS.signature] as string)).toBe(true);
  });

  it('refuses redirects, error statuses, non-JSON and oversized answers', async () => {
    const base = await listen((req, res) => {
      if (req.url === '/redirect') {
        res.statusCode = 302;
        res.setHeader('location', 'http://169.254.169.254/');
        return res.end();
      }
      if (req.url === '/fail') {
        res.statusCode = 500;
        return res.end('boom');
      }
      if (req.url === '/text') return res.end('not json');
      res.end(JSON.stringify({ big: 'x'.repeat(5000) }));
    });
    const caller = new ExtensionCaller({ maxResponseBytes: 1024 });
    const call = (endpoint: string) => caller.post({ extensionId: 'acme.x', baseUrl: base, endpoint, secret: 's', payload: {} });
    await expect(call('/redirect')).rejects.toThrow(/redirect/);
    await expect(call('/fail')).rejects.toThrow(/answered 500/);
    await expect(call('/text')).rejects.toThrow(/not JSON/);
    await expect(call('/big')).rejects.toThrow(/larger than 1 KB/);
  });

  it('gives up after the timeout', async () => {
    const base = await listen(() => {
      /* never answers */
    });
    const caller = new ExtensionCaller({ timeoutMs: 200 });
    await expect(caller.post({ extensionId: 'acme.x', baseUrl: base, endpoint: '/slow', secret: 's', payload: {} })).rejects.toThrow(
      /didn't answer/,
    );
  });

  it('never connects to cloud metadata or link-local addresses', async () => {
    for (const address of ['169.254.169.254', 'fe80::1', '::ffff:169.254.169.254']) {
      const caller = new ExtensionCaller({ lookup: fakeLookup(address), timeoutMs: 2000 });
      await expect(
        caller.post({ extensionId: 'acme.x', baseUrl: 'http://metadata.example', endpoint: '/x', secret: 's', payload: {} }),
      ).rejects.toThrow(/may not reach/);
    }
  });

  it('checks addresses written as IPs too', async () => {
    const caller = new ExtensionCaller();
    for (const baseUrl of [
      'http://169.254.169.254',
      'http://[fe80::1]',
      'http://[::ffff:169.254.169.254]',
      'http://[::ffff:a9fe:a9fe]',
      'http://[0:0:0:0:0:ffff:a9fe:a9fe]',
      'http://[64:ff9b::169.254.169.254]',
      'http://0.1.2.3',
    ]) {
      await expect(caller.post({ extensionId: 'acme.x', baseUrl, endpoint: '/x', secret: 's', payload: {} })).rejects.toThrow(
        /may not reach/,
      );
    }
  });

  it('refuses private addresses only when the operator blocks them', async () => {
    const base = await listen((_req, res) => res.end('{}'));
    await expect(
      new ExtensionCaller({ blockPrivateNetwork: true }).post({ extensionId: 'acme.x', baseUrl: base, endpoint: '/x', secret: 's', payload: {} }),
    ).rejects.toThrow(/may not reach/);
    await expect(
      new ExtensionCaller().post({ extensionId: 'acme.x', baseUrl: base, endpoint: '/x', secret: 's', payload: {} }),
    ).resolves.toMatchObject({ body: {} });
  });

  it('knows which addresses are private', () => {
    for (const ip of [
      '0.1.2.3',
      '10.1.2.3',
      '127.0.0.1',
      '169.254.169.254',
      '172.20.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '::1',
      'fd12::1',
      '::ffff:10.0.0.1',
      '::ffff:a9fe:a9fe',
      '::ffff:7f00:1',
      '0:0:0:0:0:ffff:7f00:1',
      '64:ff9b::169.254.169.254',
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '2001:4860::8888']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
});
