import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';
import { grantsFromGroups, roleFromGroups } from '../src/auth/oidc.js';
import { userForSignIn } from '../src/auth/users.js';
import { createBackupArchive, restoreBackupArchive } from '../src/cli-backup.js';
import { createSnapshot } from '@distral/core';
import type { AuthPrincipal } from '@distral/shared';

const temps: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

const adminPrincipal: AuthPrincipal = {
  subject: 'admin',
  clientId: 'test',
  scopes: ['knowledge:read', 'knowledge:write', 'raw:write', 'admin'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
  role: 'owner',
};

afterEach(async () => {
  while (temps.length > 0) {
    await fs.rm(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Public docs, reader MCP, snapshots, OIDC groups, attachments, and backup', () => {
  it('serves only active public pages via /llms.txt, /public/raw/*, /public/api/*, and zero-auth /public/mcp', async () => {
    const dataDir = await makeTempDir('distral-pub-');
    const config = loadServerConfig({
      DATA_DIR: dataDir,
      BASE_URL: 'http://127.0.0.1:3999',
      JWT_SECRET: 'test-secret-0123456789abcdef0123456789',
      AUTH_MODE: 'local',
      LOCAL_ADMIN_PASSWORD: 'test-password-12345',
    });
    const inst = await createDistralApp(config);
    try {
      const basis = { mode: 'user_directed' as const, user_intent_summary: 'seed pages' };
      await inst.knowledge.createPage(adminPrincipal, {
        page_path: 'docs/api/auth.md',
        title: 'API Auth',
        zone: 'docs',
        visibility: 'public',
        content_markdown: '# API Auth\n\nPublic bearer auth guide.',
        actor: 'admin',
        client: 'test',
        authorization_basis: basis,
      });
      await inst.knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/internal/secret.md',
        title: 'Internal Secret',
        visibility: 'private',
        content_markdown: '# Internal Secret\n\nTOP_SECRET_VALUE',
        actor: 'admin',
        client: 'test',
        authorization_basis: basis,
      });
      await inst.knowledge.createPage(adminPrincipal, {
        page_path: 'docs/api/draft-endpoint.md',
        title: 'Draft Endpoint',
        zone: 'docs',
        visibility: 'public',
        status: 'draft',
        content_markdown: '# Draft Endpoint\n\nDRAFT_ONLY_VALUE',
        actor: 'admin',
        client: 'test',
        authorization_basis: basis,
      });

      const llms = await inst.app.request('http://127.0.0.1:3999/llms.txt');
      expect(llms.status).toBe(200);
      expect(llms.headers.get('x-robots-tag')).toBe('index, follow');
      const llmsTxt = await llms.text();
      expect(llmsTxt).toContain('API Auth');
      expect(llmsTxt).not.toContain('Internal Secret');
      expect(llmsTxt).not.toContain('Draft Endpoint');

      const llmsFull = await (await inst.app.request('http://127.0.0.1:3999/llms-full.txt')).text();
      expect(llmsFull).toContain('Public bearer auth guide.');
      expect(llmsFull).not.toContain('TOP_SECRET_VALUE');
      expect(llmsFull).not.toContain('DRAFT_ONLY_VALUE');

      const raw = await inst.app.request('http://127.0.0.1:3999/public/raw/docs/api/auth.md');
      expect(raw.status).toBe(200);
      const etag = raw.headers.get('etag');
      expect(etag).toBeTruthy();
      expect(raw.headers.get('x-distral-revision')).toBeTruthy();
      const notModified = await inst.app.request('http://127.0.0.1:3999/public/raw/docs/api/auth.md', {
        headers: { 'if-none-match': etag! },
      });
      expect(notModified.status).toBe(304);

      const leakRaw = await inst.app.request('http://127.0.0.1:3999/public/raw/wiki/internal/secret.md');
      expect(leakRaw.status).toBe(404);

      // Zero-auth /public/mcp
      const mcpRes = await inst.app.request('http://127.0.0.1:3999/public/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_pages', arguments: {} },
        }),
      });
      expect(mcpRes.status).toBe(200);
      const mcpJson = (await mcpRes.json()) as { result: { content: Array<{ text: string }> } };
      const text = mcpJson.result.content[0]!.text;
      expect(text).toContain('docs/api/auth.md');
      expect(text).not.toContain('wiki/internal/secret.md');
      expect(text).not.toContain('draft-endpoint.md');

      // Non-raster attachment headers
      const uploaded = await inst.knowledge.uploadAsset(adminPrincipal, {
        workspace: 'default',
        filename: 'guide.pdf',
        data: Buffer.from('%PDF-1.7 test'),
        actor: 'admin',
        client: 'test',
        authorization_basis: basis,
      });
      const pat = createPat(inst.authStore, {
        label: 'asset-test',
        subject: 'admin',
        scopes: ['knowledge:read', 'knowledge:write'],
      });
      const assetRes = await inst.app.request(`http://127.0.0.1:3999${uploaded.url}`, {
        headers: { authorization: `Bearer ${pat.token}` },
      });
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-disposition')).toContain('attachment');
      expect(assetRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(assetRes.headers.get('content-security-policy')).toContain('sandbox');

      // Snapshot-pinned PAT
      const snap = await createSnapshot(inst.knowledge.store, { id: 'pin-v1', label: 'Pin v1', actor: 'admin' });
      const pinnedPat = createPat(inst.authStore, {
        label: 'pinned',
        subject: 'admin',
        scopes: ['knowledge:read', 'knowledge:write'],
        pinnedSnapshotId: snap.id,
      });
      const mismatch = await inst.app.request('http://127.0.0.1:3999/api/page?path=docs/api/auth.md&snapshot_id=other', {
        headers: { authorization: `Bearer ${pinnedPat.token}` },
      });
      expect(mismatch.status).toBe(403);
      expect((await mismatch.json() as { code: string }).code).toBe('SNAPSHOT_PIN_REQUIRED');

      const pinnedOk = await inst.app.request('http://127.0.0.1:3999/api/page?path=docs/api/auth.md', {
        headers: { authorization: `Bearer ${pinnedPat.token}` },
      });
      expect(pinnedOk.status).toBe(200);

      // OIDC group mapping
      const role = roleFromGroups(['readers', 'eng-admins'], { readers: 'viewer', 'eng-admins': 'admin' });
      expect(role).toBe('admin');
      const grants = grantsFromGroups(['g1', 'g2'], {
        g1: [{ workspace: 'eng', access: 'read' }],
        g2: [{ workspace: 'eng', access: 'write' }, { workspace: 'docs', access: 'read' }],
      });
      expect(grants).toEqual([
        { workspace: 'eng', access: 'write' },
        { workspace: 'docs', access: 'read' },
      ]);
      const oidcUser = userForSignIn(
        inst.authStore,
        { subject: 'bob@example.com', email: 'bob@example.com', emailVerified: true, role, workspaceGrants: grants },
        { defaultRole: 'viewer', ownerEmails: [] },
      );
      expect(oidcUser.role).toBe('admin');
      expect(oidcUser.grants).toHaveLength(2);

      // Atomic backup & restore
      const backupOut = path.join(await makeTempDir('distral-bk-'), 'backup.tar.gz');
      const restoreDir = await makeTempDir('distral-rs-');
      const bk = await createBackupArchive({ dataDir, outPath: backupOut });
      expect(bk.manifest.files.length).toBeGreaterThanOrEqual(2);
      const rs = await restoreBackupArchive({ archivePath: backupOut, targetDataDir: restoreDir });
      expect(rs.rebuiltPages).toBeGreaterThanOrEqual(3);
    } finally {
      inst.close();
    }
  });
});
