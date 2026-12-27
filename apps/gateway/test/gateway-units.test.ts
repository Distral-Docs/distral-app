import { randomBytes } from 'node:crypto';
import { isPublicRoutableIp as sharedIsPublicRoutableIp } from '@distral/shared';
import { describe, expect, it } from 'vitest';
import { loadGatewayConfig } from '../src/config.js';
import { LocalKeyWrapper, SecretBox } from '../src/crypto.js';
import { createGuardedFetch, isBlockedHost, isPublicAddress, normalizeServerAddress, trimTrailingSlashes } from '../src/egress.js';
import { metadataUrl } from '../src/backend.js';

const env = {
  GATEWAY_BASE_URL: 'https://mcp.distral.app',
  GATEWAY_JWT_SECRET: 'x'.repeat(32),
  GATEWAY_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
};

describe('SecretBox', () => {
  const box = new SecretBox(new LocalKeyWrapper(randomBytes(32)));

  it('round-trips a secret and never stores it in the clear', () => {
    const sealed = box.encrypt('refresh-token-value', 'link:1');
    expect(sealed).not.toContain('refresh-token-value');
    expect(box.decrypt(sealed, 'link:1')).toBe('refresh-token-value');
  });

  it('refuses a value moved to another row, or tampered with', () => {
    const sealed = box.encrypt('secret', 'link:1');
    expect(() => box.decrypt(sealed, 'link:2')).toThrow();
    // Flip one bit of the ciphertext (decoded bytes, so base64 padding bits can't hide it).
    const [v, wrapped, body] = sealed.split('.');
    const bytes = Buffer.from(body!, 'base64url');
    bytes[bytes.length - 1]! ^= 1;
    const tampered = `${v}.${wrapped}.${bytes.toString('base64url')}`;
    expect(() => box.decrypt(tampered, 'link:1')).toThrow();
  });

  it('refuses a value sealed under another master key', () => {
    const other = new SecretBox(new LocalKeyWrapper(randomBytes(32)));
    expect(() => other.decrypt(box.encrypt('secret', 'link:1'), 'link:1')).toThrow();
  });
});

describe('gateway config', () => {
  it('offers Distral Cloud only when CLOUD_URL is set, and normalises it', () => {
    const off = loadGatewayConfig(env);
    expect(off.baseUrl).toBe('https://mcp.distral.app');
    expect(off.cloudUrl).toBeNull();
    expect(off.cloudHost).toBe('cloud.distral.app');
    const on = loadGatewayConfig({ ...env, CLOUD_URL: 'https://Cloud.Example.com/' });
    expect(on.cloudUrl).toBe('https://cloud.example.com');
    expect(on.cloudHost).toBe('cloud.example.com');
  });

  it('refuses weak or missing secrets and non-https origins', () => {
    expect(() => loadGatewayConfig({ ...env, GATEWAY_JWT_SECRET: 'short' })).toThrow(/GATEWAY_JWT_SECRET/);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_ENCRYPTION_KEY: 'abc' })).toThrow(/GATEWAY_ENCRYPTION_KEY/);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_BASE_URL: 'http://mcp.distral.app' })).toThrow(/https/);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_BASE_URL: 'https://mcp.distral.app/mcp' })).toThrow(/origin/);
    expect(() => loadGatewayConfig({ ...env, CLOUD_URL: 'http://cloud.distral.app' })).toThrow(/CLOUD_URL/);
    expect(() => loadGatewayConfig({ ...env, CLOUD_URL: 'https://cloud.distral.app/w/acme' })).toThrow(/CLOUD_URL/);
  });

  it('accepts an optional https .png connector icon (GATEWAY_ICON_URL) for Gemini', () => {
    expect(loadGatewayConfig(env).iconUrl).toBeNull();
    const url = 'https://storage.googleapis.com/distral-public-assets/icon-512.png';
    expect(loadGatewayConfig({ ...env, GATEWAY_ICON_URL: url }).iconUrl).toBe(url);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_ICON_URL: 'http://example.com/i.png' })).toThrow(/GATEWAY_ICON_URL/);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_ICON_URL: 'https://example.com/i.svg' })).toThrow(/GATEWAY_ICON_URL/);
  });
});

describe('backend metadata location', () => {
  it('follows RFC 8414 for origins and for Cloud workspace paths', () => {
    expect(metadataUrl('https://docs.example.com')).toBe('https://docs.example.com/.well-known/oauth-authorization-server');
    expect(metadataUrl('https://cloud.distral.app/w/acme')).toBe('https://cloud.distral.app/.well-known/oauth-authorization-server/w/acme');
  });
});

describe('trailing slashes', () => {
  it('drops them like /\/+$/ did, in linear time', () => {
    for (const s of ['', '/', '///', 'a', 'a/', 'a//', '/a/b//', 'https://x.example/mcp/']) {
      expect(trimTrailingSlashes(s), s).toBe(s.replace(/\/+$/, ''));
    }
    const started = performance.now();
    const long = `https://x.example/${'/'.repeat(200_000)}mcp`;
    expect(trimTrailingSlashes(long)).toBe(long);
    expect(metadataUrl(`https://cloud.example/w/acme${'/'.repeat(50_000)}`)).toBe('https://cloud.example/.well-known/oauth-authorization-server/w/acme');
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('egress fence for self-hosted servers', () => {
  it('treats only globally routable addresses as public', () => {
    const publicSamples = ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'];
    for (const ip of publicSamples) {
      expect(isPublicAddress(ip), ip).toBe(true);
      expect(sharedIsPublicRoutableIp(ip), ip).toBe(true);
    }
    const privateSamples = [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
      '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1', '2001:db8::1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1', '0000:0000:0000:0000:0000:ffff:a9fe:a9fe',
      '::ffff:169.254.169.254', '64:ff9b::10.0.0.1', '64:ff9b:1::8.8.8.8', '::127.0.0.1', 'not-an-ip',
    ];
    for (const ip of privateSamples) {
      expect(isPublicAddress(ip), ip).toBe(false);
      expect(sharedIsPublicRoutableIp(ip), ip).toBe(false);
    }
  });

  it('turns what people type into an https origin, and refuses the rest', () => {
    expect(normalizeServerAddress('docs.example.com')).toBe('https://docs.example.com');
    expect(normalizeServerAddress(' https://Docs.Example.com/mcp?x=1 ')).toBe('https://docs.example.com');
    expect(normalizeServerAddress('https://docs.example.com:443/')).toBe('https://docs.example.com');
    for (const bad of [
      '', 'http://docs.example.com', 'https://docs.example.com:8443', 'https://user:pw@docs.example.com', 'https://10.0.0.1',
      'https://[::1]', 'localhost', 'https://intranet', 'https://printer.local', 'https://db.internal', 'ftp://docs.example.com',
    ]) {
      expect(() => normalizeServerAddress(bad), bad).toThrow();
    }
    expect(normalizeServerAddress('http://127.0.0.1:8080', { allowInsecure: true })).toBe('http://127.0.0.1:8080');
  });

  it('matches blocked hosts and their subdomains only', () => {
    expect(isBlockedHost('evil.example', ['evil.example'])).toBe(true);
    expect(isBlockedHost('docs.Evil.example', ['evil.example'])).toBe(true);
    expect(isBlockedHost('notevil.example', ['evil.example'])).toBe(false);
  });

  it('refuses to connect to hosts that resolve to private addresses, and to anything but https:443', async () => {
    const guarded = createGuardedFetch();
    await expect(guarded('https://localhost/health')).rejects.toThrow();
    await expect(guarded('https://127.0.0.1/health')).rejects.toThrow(/private or reserved/);
    await expect(guarded('http://example.com/health')).rejects.toThrow(/https on port 443/);
    await expect(guarded('https://example.com:8443/health')).rejects.toThrow(/https on port 443/);
  });

  it('allows the relaxed fence only for a gateway on localhost', () => {
    expect(() => loadGatewayConfig({ ...env, RELAY_ALLOW_INSECURE_TARGETS: 'true' })).toThrow(/local development only/);
    expect(loadGatewayConfig({ ...env, GATEWAY_BASE_URL: 'http://localhost:8787', RELAY_ALLOW_INSECURE_TARGETS: 'true' }).selfHosted.allowInsecureTargets).toBe(true);
    const c = loadGatewayConfig({ ...env, RELAY_BLOCKED_HOSTS: ' Evil.example, .bad.test ' });
    expect(c.selfHosted).toEqual({ enabled: true, blockedHosts: ['evil.example', 'bad.test'], allowInsecureTargets: false });
    expect(loadGatewayConfig({ ...env, RELAY_SELF_HOSTED: 'off' }).selfHosted.enabled).toBe(false);
    expect(() => loadGatewayConfig({ ...env, RELAY_RATE_LIMIT_PER_SECOND: '0' })).toThrow();
  });
});

describe('ChatGPT domain verification', () => {
  it('serves the challenge token alone, and 404 when none is set', async () => {
    const { createGatewayApp } = await import('../src/app.js');
    const { SqliteGatewayStore } = await import('../src/store.js');
    const withToken = await createGatewayApp(loadGatewayConfig({ ...env, OPENAI_APPS_CHALLENGE: ' tok_abc123 ' }), { store: new SqliteGatewayStore(':memory:') });
    const res = await withToken.app.request('/.well-known/openai-apps-challenge');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('tok_abc123');
    const without = await createGatewayApp(loadGatewayConfig(env), { store: new SqliteGatewayStore(':memory:') });
    expect((await without.app.request('/.well-known/openai-apps-challenge')).status).toBe(404);
    expect(() => loadGatewayConfig({ ...env, OPENAI_APPS_CHALLENGE: 'has space' })).toThrow();
  });
});

describe('initialize icon rewrite', async () => {
  const { isInitializeRequest, rewriteInitializeIcons } = await import('../src/relay.js');
  const icons = [{ src: 'https://mcp.example/icon-192.png', mimeType: 'image/png', sizes: ['192x192'] }];
  const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).buffer as ArrayBuffer;

  it('spots a single initialize call only', () => {
    expect(isInitializeRequest(enc({ jsonrpc: '2.0', id: 1, method: 'initialize' }))).toBe(true);
    expect(isInitializeRequest(enc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toBe(false);
    expect(isInitializeRequest(enc([{ method: 'initialize' }]))).toBe(false);
    expect(isInitializeRequest(new TextEncoder().encode('not json').buffer as ArrayBuffer)).toBe(false);
  });

  it('points serverInfo.icons here in JSON and SSE answers, and leaves other text alone', () => {
    const answer = { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'distral-docs', icons: [{ src: 'https://other/i.png' }] } } };
    expect(JSON.parse(rewriteInitializeIcons(JSON.stringify(answer), icons)).result.serverInfo.icons).toEqual(icons);
    const sse = `event: message\ndata: ${JSON.stringify(answer)}\n\n`;
    const out = rewriteInitializeIcons(sse, icons);
    expect(out.startsWith('event: message\ndata: ')).toBe(true);
    expect(JSON.parse(out.split('\n')[1]!.slice(6)).result.serverInfo.icons).toEqual(icons);
    expect(rewriteInitializeIcons('data: not-json\n\n', icons)).toBe('data: not-json\n\n');
  });
});
