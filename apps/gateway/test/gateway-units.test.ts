import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadGatewayConfig } from '../src/config.js';
import { LocalKeyWrapper, SecretBox } from '../src/crypto.js';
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
