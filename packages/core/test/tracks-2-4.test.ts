import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ValidationError,
  parseExtensionManifest,
  serializeCanonicalMarkdown,
  type AuthPrincipal,
} from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  ProposalService,
  SqliteSearchIndex,
  captureBrainstorm,
  createSnapshot,
  detectUntrackedCodeSurfaces,
  exportSnapshotTarball,
  importers,
  mergeOntologyContributions,
  openStateDb,
  renderSpecOperation,
  runDocHygieneSweep,
  type ActiveExtension,
} from '@distral/core';

const temps: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

const adminPrincipal: AuthPrincipal = {
  subject: 'alice@example.com',
  clientId: 'test',
  scopes: ['knowledge:read', 'knowledge:write', 'raw:write', 'admin'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
  role: 'owner',
};

const agentPrincipal: AuthPrincipal = {
  subject: 'coding-agent',
  clientId: 'mcp-agent',
  scopes: ['knowledge:read', 'knowledge:write', 'raw:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'agent',
  role: 'editor',
};

async function createKnowledgeFixture() {
  const dir = await makeTempDir('distral-t24-');
  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const stateDb = openStateDb(path.join(dir, 'state.db'));
  const audit = new AuditStore(stateDb);
  const knowledge = new KnowledgeService({
    store,
    index,
    audit,
    assetStagingDir: path.join(dir, 'staging'),
  });
  await knowledge.init();
  return { dir, store, index, stateDb, audit, knowledge };
}

afterEach(async () => {
  while (temps.length > 0) {
    const dir = temps.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Tracks 2–4 core capabilities', () => {
  it('merges extension ontology additively and executes typed query + supersede rewriting', async () => {
    const packRaw = await fs.readFile(
      path.resolve(process.cwd(), 'docs/extensions/packs/distral.adr-pack.distral-extension.json'),
      'utf8',
    );
    const parsedPack = parseExtensionManifest(JSON.parse(packRaw), { allowReservedPublisher: true });
    expect(parsedPack.ok).toBe(true);
    const adrExt = {
      id: 'distral.adr-pack',
      manifest: parsedPack.ok ? parsedPack.manifest : undefined,
      workspaces: ['*'],
      granted_permissions: [],
    } as unknown as ActiveExtension;
    const merged = mergeOntologyContributions(
      {
        version: 1,
        enforcement: 'warn',
        types: { decision: { description: 'ADR', properties: { status_code: { type: 'string' } }, required_properties: [], required_sections: [], additional_properties: true } },
        relations: { depends_on: { description: 'dep', from: ['architecture'], to: ['decision'] } },
      },
      [adrExt],
    );
    expect(merged?.types.decision?.properties.status_code).toBeDefined();
    expect(merged?.types.decision?.properties.decision_driver).toBeDefined();
    expect(merged?.relations.supersedes_adr?.inverse).toBe('superseded_by_adr');

    const { knowledge, index, stateDb } = await createKnowledgeFixture();
    try {
      const basis = { mode: 'user_directed' as const, user_intent_summary: 'test ontology' };
      const oldPage = await knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/eng/old-auth.md',
        title: 'Old Auth',
        page_type: 'decision',
        properties: { tier: 1 },
        content_markdown: '# Old Auth\n\nLegacy auth.',
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });
      const newPage = await knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/eng/new-auth.md',
        title: 'New Auth',
        page_type: 'decision',
        properties: { tier: 2 },
        content_markdown: '# New Auth\n\nOAuth 2.1.',
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });
      await knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/eng/gateway.md',
        title: 'Gateway',
        page_type: 'architecture',
        relations: [{ rel: 'depends_on', to: 'wiki/eng/old-auth.md' }],
        content_markdown: '# Gateway\n\nUses [[wiki/eng/old-auth.md]].',
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });

      const qRes = await knowledge.queryOntology(adminPrincipal, {
        page_type: 'decision',
        where: [{ property: 'tier', op: 'gte', value: 1 }],
        group_by: 'page_type',
      });
      expect(qRes.total).toBe(2);
      expect(qRes.groups?.decision).toBe(2);

      const trav = await knowledge.queryOntology(adminPrincipal, {
        mode: 'traverse',
        from_page: 'wiki/eng/gateway.md',
        max_hops: 2,
      });
      expect(trav.items.some((r) => r.page_path === 'wiki/eng/old-auth.md')).toBe(true);

      await knowledge.linkPages(adminPrincipal, {
        action: 'supersede',
        source_path: newPage.page_path,
        target_path: oldPage.page_path,
        expected_revision: newPage.revision,
        target_expected_revision: oldPage.revision,
        rationale: 'Upgrade to OAuth 2.1',
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });

      const gwAfter = await knowledge.readPage(adminPrincipal, { page_path: 'wiki/eng/gateway.md' });
      expect(gwAfter.frontmatter.relations?.some((r) => r.to === 'wiki/eng/new-auth.md')).toBe(true);
    } finally {
      index.close();
      stateDb.close();
    }
  });

  it('keeps wiki serialization byte-identical, supports docs/ zone, and guards docs/specs/', async () => {
    const legacy = serializeCanonicalMarkdown(
      {
        id: 'dst_legacy',
        title: 'Legacy',
        workspace: 'default',
        zone: 'wiki',
        visibility: 'private',
        page_type: 'note',
        status: 'active',
        tags: [],
        created_at: '2027-01-01T00:00:00.000Z',
        updated_at: '2027-01-01T00:00:00.000Z',
        sources: [],
        related: [],
        supersedes: [],
        superseded_by: null,
        superseded_decisions: [],
      },
      '# Legacy\n',
    );
    expect(legacy).not.toContain('zone:');
    expect(legacy).not.toContain('visibility:');

    const { knowledge, index, stateDb } = await createKnowledgeFixture();
    try {
      const proposals = new ProposalService({ db: stateDb, knowledge });
      proposals.init();
      await expect(
        captureBrainstorm({ knowledge, proposals }, agentPrincipal, {
          topic: 'Spec Draft',
          summary: 'Drafting a specification directly into docs/eng/specs should be blocked for non-propose agent calls.',
          page_path: 'docs/eng/specs/auth.md',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'write spec' },
        }),
      ).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });

      const staged = await captureBrainstorm({ knowledge, proposals }, agentPrincipal, {
        topic: 'Spec Draft',
        summary: 'Drafting a specification via proposal into docs/eng/specs should be staged cleanly for human review.',
        page_path: 'docs/eng/specs/auth.md',
        mode: 'propose',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'propose spec' },
      });
      expect(staged.action_taken).toBe('proposed');
      expect(staged.proposal_id).toBeTruthy();
    } finally {
      index.close();
      stateDb.close();
    }
  });

  it('renders OpenAPI operations with $ref resolution, detects untracked code, and runs hygiene sweeps', async () => {
    const specYaml = `
openapi: 3.1.0
info:
  title: Billing API
  version: 2.0.0
servers:
  - url: https://api.example.com
paths:
  /v2/invoices:
    post:
      operationId: createInvoice
      summary: Create invoice
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/InvoiceInput'
      responses:
        '201':
          description: Created
components:
  schemas:
    InvoiceInput:
      type: object
      required: [amount]
      properties:
        amount:
          type: number
          example: 42
`;
    const op = renderSpecOperation(specYaml, { operation_id: 'createInvoice' });
    expect(op.method).toBe('POST');
    expect(op.path).toBe('/v2/invoices');
    expect(op.request_body?.fields[0]?.name).toBe('amount');
    expect(op.snippets.curl).toContain('https://api.example.com/v2/invoices');

    const untracked = detectUntrackedCodeSurfaces({
      files: [
        {
          path: 'src/routes/billing.ts',
          status: 'added',
          patch: "+export function createInvoice() {}\n+app.post('/v2/invoices', handler)\n+const url = process.env.BILLING_HOST",
        },
      ],
      matchedFiles: new Set(),
      workspace: 'eng',
      repo: 'acme/api',
    });
    expect(untracked).toHaveLength(1);
    expect(untracked[0]!.exports).toContain('createInvoice');
    expect(untracked[0]!.routes).toContain('POST /v2/invoices');

    const { knowledge, index, stateDb } = await createKnowledgeFixture();
    try {
      const basis = { mode: 'user_directed' as const, user_intent_summary: 'hygiene' };
      await knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/eng/service-a.md',
        title: 'Auth Service Overview',
        content_markdown: '# Auth Service Overview\n\nsession_ttl = 3600s\n\nSee [[wiki/eng/missing.md]].',
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });
      await knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/eng/service-b.md',
        title: 'Auth Service Overview Guide',
        content_markdown: '# Auth Service Overview Guide\n\nsession_ttl = 7200s',
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });
      const report = await runDocHygieneSweep({ knowledge, principal: adminPrincipal, workspace: 'eng' });
      expect(report.broken_links.length).toBeGreaterThanOrEqual(1);
      expect(report.contradictions.some((c) => c.kind === 'scalar_mismatch')).toBe(true);
      expect(report.near_duplicates.length).toBeGreaterThanOrEqual(1);
    } finally {
      index.close();
      stateDb.close();
    }
  });

  it('enforces .distral/policies.yaml with audit receipt, deterministic snapshot tarballs, safe PDF uploads, and Confluence XML import', async () => {
    const { store, knowledge, index, stateDb, audit } = await createKnowledgeFixture();
    try {
      await store.commitFilesAtomic(
        [
          {
            relPath: '.distral/policies.yaml',
            content: `version: 1\ndefault_effect: allow\nrules:\n  - id: no-agent-drafts\n    description: Agents cannot read drafts\n    effect: deny\n    match:\n      actor_types: [agent]\n      statuses: [draft]\n`,
          },
        ],
        { operation: 'update', actor: 'alice', client: 'test', pageIds: [], summary: 'add policy' },
      );

      const basis = { mode: 'user_directed' as const, user_intent_summary: 'policy test' };
      await knowledge.createPage(adminPrincipal, {
        page_path: 'wiki/eng/secret-draft.md',
        title: 'Secret Draft',
        status: 'draft',
        content_markdown: '# Secret Draft\n\nConfidential.',
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });

      await expect(
        knowledge.readPage(agentPrincipal, { page_path: 'wiki/eng/secret-draft.md' }),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED' });

      const denied = audit.query({ outcome: 'rejected' });
      expect(denied.some((r) => r.policyId === 'no-agent-drafts')).toBe(true);

      const search = await knowledge.searchKnowledge(agentPrincipal, { query: 'Confidential' });
      expect(search.hits.some((h) => h.page_path === 'wiki/eng/secret-draft.md')).toBe(false);

      // Snapshot export determinism
      const snap = await createSnapshot(store, { id: 'v1-0', label: 'v1.0', actor: 'alice' });
      const exp1 = await exportSnapshotTarball(store, snap);
      const exp2 = await exportSnapshotTarball(store, snap);
      expect(exp1.sha256).toBe(exp2.sha256);
      expect(exp1.buffer.equals(exp2.buffer)).toBe(true);

      // Safe PDF upload accepted, SVG rejected
      const pdf = await knowledge.uploadAsset(adminPrincipal, {
        workspace: 'eng',
        filename: 'runbook.pdf',
        data: Buffer.from('%PDF-1.7 test'),
        actor: 'alice',
        client: 'test',
        authorization_basis: basis,
      });
      expect(pdf.mime_type).toBe('application/pdf');
      await expect(
        knowledge.uploadAsset(adminPrincipal, {
          workspace: 'eng',
          filename: 'bad.svg',
          data: Buffer.from('<svg></svg>'),
          actor: 'alice',
          client: 'test',
          authorization_basis: basis,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      // Confluence XML importer
      const entitiesXml = `<?xml version="1.0" encoding="UTF-8"?>
<hibernate-generic>
  <object class="Space" package="com.atlassian.confluence.spaces">
    <id name="id">1</id>
    <property name="key">ENG</property>
    <property name="name">Engineering</property>
  </object>
  <object class="BodyContent" package="com.atlassian.confluence.core">
    <id name="id">10</id>
    <property name="body"><![CDATA[<p>Track <ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">ENG-99</ac:parameter></ac:structured-macro></p><p><ac:link><ri:attachment ri:filename="spec.pdf"/><ac:plain-text-link-body>Spec PDF</ac:plain-text-link-body></ac:link></p>]]></property>
  </object>
  <object class="Label" package="com.atlassian.confluence.labels">
    <id name="id">20</id>
    <property name="name">architecture</property>
  </object>
  <object class="Labelling" package="com.atlassian.confluence.labels">
    <id name="id">21</id>
    <property name="label"><id name="id">20</id></property>
    <property name="content"><id name="id">100</id></property>
  </object>
  <object class="Attachment" package="com.atlassian.confluence.pages">
    <id name="id">30</id>
    <property name="title">spec.pdf</property>
    <property name="contentStatus">current</property>
    <property name="containerContent"><id name="id">100</id></property>
  </object>
  <object class="Page" package="com.atlassian.confluence.pages">
    <id name="id">100</id>
    <property name="title">Design Spec</property>
    <property name="contentStatus">current</property>
    <property name="space"><id name="id">1</id></property>
    <collection name="bodyContents"><element class="BodyContent"><id name="id">10</id></element></collection>
  </object>
  <object class="Page" package="com.atlassian.confluence.pages">
    <id name="id">101</id>
    <property name="title">Design Spec</property>
    <property name="contentStatus">historical</property>
    <property name="originalVersion"><id name="id">100</id></property>
  </object>
</hibernate-generic>`;
      const tree = new importers.SourceTree([
        { path: 'entities.xml', data: Buffer.from(entitiesXml, 'utf8') },
        { path: 'exportDescriptor.properties', data: Buffer.from('spaceKey=ENG\n', 'utf8') },
        { path: 'attachments/100/30/1', data: Buffer.from('%PDF-1.7 spec') },
      ]);
      expect(importers.detectImportSource(tree)?.id).toBe('confluence-xml');
      const exp = await importers.readExport(tree, 'confluence-xml');
      expect(exp.pages).toHaveLength(1);
      expect(exp.pages[0]!.tags).toContain('architecture');
      expect(exp.pages[0]!.properties?.confluence_version_count).toBe(2);
      expect(exp.pages[0]!.body).toContain('```ext:distral.jira/issue');
      const plan = importers.planImport(exp, { workspace: 'eng' });
      expect(plan.assets.length).toBe(1);
    } finally {
      index.close();
      stateDb.close();
    }
  });
});
