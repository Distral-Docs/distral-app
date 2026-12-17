import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadGatewayConfig } from '../src/config.js';
import { LocalKeyWrapper, SecretBox } from '../src/crypto.js';
import { createGuardedFetch, isBlockedHost, isPublicAddress, normalizeServerAddress } from '../src/egress.js';
import { StaticTenantResolver } from '../src/tenants.js';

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
  it('loads tenants and normalises URLs', () => {
    const c = loadGatewayConfig({ ...env, CLOUD_TENANTS: '{"acme":"https://acme.cloud.example/"}' });
    expect(c.baseUrl).toBe('https://mcp.distral.app');
    expect(c.cloudTenants).toEqual({ acme: 'https://acme.cloud.example' });
    expect(c.cloudTenantDomain).toBe('cloud.distral.app');
    expect(loadGatewayConfig({ ...env, CLOUD_TENANT_DOMAIN: 'Cloud.Example.com' }).cloudTenantDomain).toBe('cloud.example.com');
  });

  it('refuses weak or missing secrets and non-https origins', () => {
    expect(() => loadGatewayConfig({ ...env, GATEWAY_JWT_SECRET: 'short' })).toThrow(/GATEWAY_JWT_SECRET/);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_ENCRYPTION_KEY: 'abc' })).toThrow(/GATEWAY_ENCRYPTION_KEY/);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_BASE_URL: 'http://mcp.distral.app' })).toThrow(/https/);
    expect(() => loadGatewayConfig({ ...env, GATEWAY_BASE_URL: 'https://mcp.distral.app/mcp' })).toThrow(/origin/);
    expect(() => loadGatewayConfig({ ...env, CLOUD_TENANTS: '{"Bad Name":"https://x.example"}' })).toThrow();
    expect(() => loadGatewayConfig({ ...env, CLOUD_TENANT_DOMAIN: 'evil.example/"><script>' })).toThrow(/CLOUD_TENANT_DOMAIN/);
  });
});

describe('StaticTenantResolver', () => {
  const r = new StaticTenantResolver({ acme: 'https://acme.cloud.example' });
  it('matches names case-insensitively and nothing else', async () => {
    expect(await r.resolve(' ACME ')).toBe('https://acme.cloud.example');
    expect(await r.resolve('other')).toBeNull();
    expect(await r.resolve('__proto__')).toBeNull();
    expect(await r.resolve('constructor')).toBeNull();
  });
});

describe('egress fence for self-hosted servers', () => {
  it('treats only globally routable addresses as public', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
      '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1', '2001:db8::1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '64:ff9b::10.0.0.1', '::127.0.0.1', 'not-an-ip',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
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
