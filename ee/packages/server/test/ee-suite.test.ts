// Copyright (c) Distral. Commercial license — see ee/LICENSE.
import { generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../../../../apps/server/src/config.js';
import { createPat } from '../../../../apps/server/src/auth/tokens.js';
import { signLicenseKey } from '../../licensing/src/index.js';
import { createEnterpriseDistralApp } from '../src/index.js';
import type { AuthPrincipal } from '@distral/shared';

const temps: string[] = [];
afterEach(async () => {
  while (temps.length) await fs.rm(temps.pop()!, { recursive: true, force: true });
});

function makeEd25519Pair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

describe('Commercial ee/ suite', () => {
  it('returns 402 FEATURE_NOT_LICENSED under Community fallback', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ee-comm-'));
    temps.push(dataDir);
    const config = loadServerConfig({
      DATA_DIR: dataDir,
      BASE_URL: 'http://127.0.0.1:4100',
      JWT_SECRET: 'test-secret-0123456789abcdef0123456789',
      AUTH_MODE: 'local',
      LOCAL_ADMIN_PASSWORD: 'test-password-12345',
    });
    const inst = await createEnterpriseDistralApp(config, {
      scim: { bearerToken: 'scim-secret' },
    });
    try {
      expect(inst.features.edition).toBe('community');
      const scimRes = await inst.app.request('http://127.0.0.1:4100/scim/v2/Users', {
        headers: { authorization: 'Bearer scim-secret' },
      });
      expect(scimRes.status).toBe(402);

      const pat = createPat(inst.authStore, {
        label: 'admin',
        subject: 'admin',
        scopes: ['knowledge:read', 'knowledge:write', 'admin'],
      });
      const aclRes = await inst.app.request('http://127.0.0.1:4100/api/admin/permissions/rules', {
        headers: { authorization: `Bearer ${pat.token}` },
      });
      expect(aclRes.status).toBe(402);

      const auditRes = await inst.app.request('http://127.0.0.1:4100/api/admin/audit/export', {
        headers: { authorization: `Bearer ${pat.token}` },
      });
      expect(auditRes.status).toBe(402);
    } finally {
      inst.close();
    }
  });

  it('enforces licensed ACLs, SCIM deactivation, SAML ACS, audit export, and lock-safe external sync', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ee-lic-'));
    temps.push(dataDir);
    const { publicKeyPem, privateKeyPem } = makeEd25519Pair();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsaPubPem = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const rsaPrivPem = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    const licenseKey = signLicenseKey(
      {
        license_id: 'lic_test_1',
        licensee: 'Acme Corp',
        edition: 'enterprise',
        features: ['scim_provisioning', 'sso_enforcement', 'audit_log_export', 'advanced_permissions', 'external_sync'],
        issued_at: new Date(Date.now() - 60_000).toISOString(),
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      },
      privateKeyPem,
    );

    const config = loadServerConfig({
      DATA_DIR: dataDir,
      BASE_URL: 'http://127.0.0.1:4101',
      JWT_SECRET: 'test-secret-0123456789abcdef0123456789',
      AUTH_MODE: 'local',
      LOCAL_ADMIN_PASSWORD: 'test-password-12345',
    });
    const inst = await createEnterpriseDistralApp(config, {
      licenseKey,
      licensePublicKeyPem: publicKeyPem,
      scim: { bearerToken: 'scim-secret' },
      sso: {
        blockPasswordLogin: true,
        saml: { entityId: 'distral-sp', acsUrl: 'http://127.0.0.1:4101/sso/saml/acs', idpCertificatePem: rsaPubPem },
      },
    });
    try {
      expect(inst.features.edition).toBe('enterprise');
      const loginBlocked = await inst.app.request('http://127.0.0.1:4101/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'test-password-12345' }),
      });
      expect(loginBlocked.status).toBe(403);

      // SCIM create + deactivate
      const scimCreate = await inst.app.request('http://127.0.0.1:4101/scim/v2/Users', {
        method: 'POST',
        headers: { authorization: 'Bearer scim-secret', 'content-type': 'application/json' },
        body: JSON.stringify({ userName: 'eve@acme.com', displayName: 'Eve' }),
      });
      expect(scimCreate.status).toBe(201);
      const eve = (await scimCreate.json()) as { id: string };
      const scimPatch = await inst.app.request(`http://127.0.0.1:4101/scim/v2/Users/${eve.id}`, {
        method: 'PATCH',
        headers: { authorization: 'Bearer scim-secret', 'content-type': 'application/json' },
        body: JSON.stringify({ Operations: [{ op: 'replace', path: 'active', value: false }] }),
      });
      expect(scimPatch.status).toBe(200);
      expect((await scimPatch.json() as { active: boolean }).active).toBe(false);

      // SAML ACS
      const assertion = '<saml:Assertion><saml:NameID>carol@acme.com</saml:NameID></saml:Assertion>';
      const sigB64 = sign('RSA-SHA256', Buffer.from(assertion, 'utf8'), rsaPrivPem).toString('base64');
      const acsRes = await inst.app.request('http://127.0.0.1:4101/sso/saml/acs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assertion_xml: assertion, signature_b64: sigB64 }),
      });
      expect(acsRes.status).toBe(200);

      // Page-level ACL
      const adminPrincipal: AuthPrincipal = {
        subject: 'admin',
        clientId: 'test',
        scopes: ['knowledge:read', 'knowledge:write', 'admin'],
        workspaces: ['*'],
        authType: 'pat',
        actorType: 'human',
        role: 'owner',
      };
      const viewerPrincipal: AuthPrincipal = {
        subject: 'viewer',
        clientId: 'test',
        scopes: ['knowledge:read'],
        workspaces: ['*'],
        authType: 'pat',
        actorType: 'human',
        role: 'viewer',
      };
      await inst.knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/eng/hr-secret.md',
        title: 'HR Secret',
        content_markdown: '# HR Secret\n\nPrivate.',
        actor: 'admin',
        client: 'test',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed' },
      });
      inst.enterprisePermissions!.addRule({
        workspace: 'eng',
        path_pattern: 'wiki/eng/hr-*.md',
        subject_kind: 'role',
        subject_value: 'viewer',
        effect: 'deny',
        access: 'read',
      });
      await expect(inst.knowledge.readPage(viewerPrincipal, { page_path: 'wiki/eng/hr-secret.md' })).rejects.toMatchObject({
        code: 'WORKSPACE_FORBIDDEN',
      });

      // Audit export (CEF)
      const pat = createPat(inst.authStore, {
        label: 'admin',
        subject: 'admin',
        scopes: ['knowledge:read', 'knowledge:write', 'admin'],
      });
      const cefRes = await inst.app.request('http://127.0.0.1:4101/api/admin/audit/export?format=cef', {
        headers: { authorization: `Bearer ${pat.token}` },
      });
      expect(cefRes.status).toBe(200);
      expect(await cefRes.text()).toContain('CEF:0|Distral|DistralDocs');

      // External sync stages proposal when page has distral:lock
      const sync1 = await inst.externalSync!.syncBatch(adminPrincipal, [
        {
          external_id: 'pg-1',
          source: 'confluence',
          cursor: 'c1',
          page_path: 'wiki/eng/ext.md',
          workspace: 'eng',
          title: 'Ext Page',
          markdown: '# Ext Page\n\n<!-- distral:lock -->\nHuman note\n<!-- /distral:lock -->',
          updated_at: '2027-01-01T00:00:00.000Z',
        },
      ]);
      expect(sync1[0]!.action).toBe('created');
      const sync2 = await inst.externalSync!.syncBatch(adminPrincipal, [
        {
          external_id: 'pg-1',
          source: 'confluence',
          cursor: 'c2',
          page_path: 'wiki/eng/ext.md',
          workspace: 'eng',
          title: 'Ext Page',
          markdown: '# Ext Page\n\nChanged remote text',
          updated_at: '2027-01-02T00:00:00.000Z',
        },
      ]);
      expect(sync2[0]!.action).toBe('proposed_locked_or_modified');
    } finally {
      inst.close();
    }
  });
});
