import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { OntologySchema, type AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  SqliteSearchIndex,
  markdownHeadings,
  validateAgainstOntology,
} from '@distral/core';

/**
 * The ontology is what lets a chatbot and a coding agent write the same facts the
 * same way: typed properties on pages, and named relations between them, checked
 * on every write with errors an agent can act on.
 */

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const agent: AuthPrincipal = {
  subject: 'claude-code@local',
  clientId: 'claude-code',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

const basis = { mode: 'user_directed' as const, user_intent_summary: 'Record the auth design we agreed' };

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ontology-'));
  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const service = new KnowledgeService({ store, index, audit: new AuditStore(index.db) });
  await service.init();
  cleanups.push(async () => {
    index.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const writeOntology = (doc: unknown) => fs.writeFile(path.join(dir, 'repo', '_schema/ontology.yaml'), YAML.stringify(doc));
  const create = (p: Record<string, unknown>) =>
    service.createPage(agent, {
      actor: 'claude-code',
      client: 'claude-code',
      authorization_basis: basis,
      content_markdown: '## Context\n\nWhy.\n\n## Decision\n\nWhat.',
      ...p,
    } as never);
  return { dir, service, index, writeOntology, create };
}

async function errorOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return err as { code: string; details: { issues: Array<{ code: string; field: string; allowed?: string[] }> } };
  }
  throw new Error('expected the write to fail');
}

describe('typed ontology', () => {
  it('new wikis start with a valid ontology that requires nothing', async () => {
    const { dir, service } = await setup();
    const raw = await fs.readFile(path.join(dir, 'repo', '_schema/ontology.yaml'), 'utf8');
    const parsed = OntologySchema.parse(YAML.parse(raw));
    expect(Object.keys(parsed.relations)).toEqual(expect.arrayContaining(['depends_on', 'implements', 'decided_in', 'part_of']));
    const schema = await service.getSchema(agent);
    expect(schema.ontology_summary).toContain('implements:');
    expect(schema.allowed_page_types).toContain('decision');
  });

  it('stores typed properties and relations, and the target page sees the relation as a backlink', async () => {
    const { service, create } = await setup();
    await create({
      page_path: 'wiki/default/auth-decision.md',
      title: 'Use short-lived JWTs',
      page_type: 'decision',
      properties: { decision_status: 'accepted', decided_on: '2026-12-15', owner: 'Atreya' },
    });
    const spec = await create({
      page_path: 'wiki/default/token-spec.md',
      title: 'Token spec',
      page_type: 'spec',
      properties: { spec_status: 'draft' },
      relations: [{ rel: 'implements', to: 'wiki/default/auth-decision.md' }],
    });
    expect(spec.ontology_warnings).toBeUndefined();

    const decision = await service.readPage(agent, { page_path: 'wiki/default/auth-decision.md' });
    expect(decision.frontmatter.properties).toEqual({ decision_status: 'accepted', decided_on: '2026-12-15', owner: 'Atreya' });
    expect(decision.backlinks).toContainEqual(
      expect.objectContaining({ source_path: 'wiki/default/token-spec.md', link_type: 'rel:implements' }),
    );
    const specPage = await service.readPage(agent, { page_path: 'wiki/default/token-spec.md' });
    expect(specPage.frontmatter.relations).toEqual([{ rel: 'implements', to: 'wiki/default/auth-decision.md' }]);
    expect(specPage.outgoing_links).toContainEqual(expect.objectContaining({ link_type: 'rel:implements' }));
  });

  it('rejects a bad write with issues an agent can fix, and the fixed write goes through', async () => {
    const { create } = await setup();
    await create({ page_path: 'wiki/default/runbook.md', title: 'Rotate keys', page_type: 'runbook', content_markdown: 'Steps.' });

    const err = await errorOf(
      create({
        page_path: 'wiki/default/auth-decision.md',
        title: 'Use short-lived JWTs',
        page_type: 'decision',
        properties: { decision_status: 'done', decided_on: 'last tuesday' },
        relations: [
          { rel: 'implemented_by', to: 'wiki/default/runbook.md' },
          { rel: 'part_of', to: 'wiki/default/runbook.md' },
          { rel: 'depends_on', to: 'wiki/default/nope.md' },
        ],
      }),
    );
    expect(err.code).toBe('ONTOLOGY_VIOLATION');
    const byCode = Object.fromEntries(err.details.issues.map((i) => [`${i.code}@${i.field}`, i]));
    expect(byCode['WRONG_PROPERTY_TYPE@properties.decision_status']?.allowed).toEqual(['proposed', 'accepted', 'rejected', 'superseded']);
    expect(byCode['WRONG_PROPERTY_TYPE@properties.decided_on']).toBeDefined();
    expect(byCode['UNKNOWN_RELATION@relations[0].rel']?.allowed).toContain('implements');
    expect(byCode['RELATION_TARGET_WRONG_TYPE@relations[1].to']?.allowed).toEqual(['architecture', 'spec', 'index']);
    expect(byCode['RELATION_TARGET_MISSING@relations[2].to']).toBeDefined();

    // Nothing was written.
    const again = await create({
      page_path: 'wiki/default/auth-decision.md',
      title: 'Use short-lived JWTs',
      page_type: 'decision',
      properties: { decision_status: 'accepted', decided_on: '2026-12-15' },
      relations: [{ rel: 'depends_on', to: 'wiki/default/runbook.md' }],
    });
    expect(again.page_path).toBe('wiki/default/auth-decision.md');
  });

  it('checks updates too, and keeps typed data when an update leaves it out', async () => {
    const { service, create } = await setup();
    const made = await create({
      page_path: 'wiki/default/auth-decision.md',
      title: 'Use short-lived JWTs',
      page_type: 'decision',
      properties: { decision_status: 'proposed' },
    });
    const bad = await errorOf(
      service.updatePage(agent, {
        page_path: made.page_path,
        expected_revision: made.revision,
        content_markdown: '## Context\n\nWhy.\n\n## Decision\n\nWhat, revised.',
        properties: { decision_status: 'maybe' },
        actor: 'chatgpt',
        client: 'chatgpt',
        authorization_basis: basis,
      }),
    );
    expect(bad.code).toBe('ONTOLOGY_VIOLATION');

    const ok = await service.updatePage(agent, {
      page_path: made.page_path,
      expected_revision: made.revision,
      content_markdown: '## Context\n\nWhy.\n\n## Decision\n\nWhat, revised.',
      actor: 'chatgpt',
      client: 'chatgpt',
      authorization_basis: basis,
    });
    const page = await service.readPage(agent, { page_path: ok.page_path });
    expect(page.frontmatter.properties).toEqual({ decision_status: 'proposed' });
  });

  it('enforces team rules: required properties, required sections, closed property sets, max edges', async () => {
    const { writeOntology, create } = await setup();
    await writeOntology({
      version: 1,
      types: {
        decision: {
          properties: { owner: { type: 'string' } },
          required_properties: ['owner'],
          additional_properties: false,
          required_sections: ['Context', 'Decision', 'Consequences'],
        },
        architecture: {},
      },
      relations: { part_of: { to: ['architecture'], max: 1 } },
    });
    await create({ page_path: 'wiki/default/a.md', title: 'System A', page_type: 'architecture', content_markdown: 'A' });
    await create({ page_path: 'wiki/default/b.md', title: 'System B', page_type: 'architecture', content_markdown: 'B' });

    const err = await errorOf(
      create({
        page_path: 'wiki/default/d.md',
        title: 'D',
        page_type: 'decision',
        properties: { colour: 'blue' },
        relations: [
          { rel: 'part_of', to: 'wiki/default/a.md' },
          { rel: 'part_of', to: 'wiki/default/b.md' },
        ],
      }),
    );
    expect(err.details.issues.map((i) => i.code).sort()).toEqual(
      ['MISSING_PROPERTY', 'MISSING_SECTION', 'TOO_MANY_RELATIONS', 'UNKNOWN_PROPERTY'].sort(),
    );

    const ok = await create({
      page_path: 'wiki/default/d.md',
      title: 'D',
      page_type: 'decision',
      properties: { owner: 'Atreya' },
      relations: [{ rel: 'part_of', to: 'dst_default_a' }],
      content_markdown: '## Context\n\nx\n\n## Decision\n\ny\n\n### Consequences\n\nz',
    });
    expect(ok.page_id).toBe('dst_default_d');
  });

  it('warn mode commits and reports instead of rejecting', async () => {
    const { writeOntology, create } = await setup();
    await writeOntology({ version: 1, enforcement: 'warn', relations: { depends_on: {} } });
    const res = await create({
      page_path: 'wiki/default/x.md',
      title: 'X',
      relations: [{ rel: 'blocks', to: 'wiki/index.md' }],
    });
    expect(res.revision).toBeTruthy();
    expect(res.ontology_warnings?.[0]?.code).toBe('UNKNOWN_RELATION');
  });

  it('a relation cannot reach into a workspace the writer cannot read', async () => {
    const { service, create } = await setup();
    await create({ page_path: 'wiki/secret/plan.md', title: 'Plan', workspace: 'secret', page_type: 'spec', content_markdown: 'x' });
    const scoped: AuthPrincipal = { ...agent, workspaces: ['default'] };
    const err = await errorOf(
      service.createPage(scoped, {
        page_path: 'wiki/default/y.md',
        title: 'Y',
        content_markdown: 'y',
        relations: [{ rel: 'depends_on', to: 'wiki/secret/plan.md' }],
        actor: 'a',
        client: 'a',
        authorization_basis: basis,
      }),
    );
    expect(err.details.issues[0]?.code).toBe('RELATION_TARGET_MISSING');
  });

  it('pages without typed data keep their exact file format', async () => {
    const { dir, create } = await setup();
    await create({ page_path: 'wiki/default/plain.md', title: 'Plain', content_markdown: 'Just text.' });
    const raw = await fs.readFile(path.join(dir, 'repo', 'wiki/default/plain.md'), 'utf8');
    expect(raw).not.toContain('properties:');
    expect(raw).not.toContain('relations:');
  });
});

describe('ontology helpers', () => {
  it('reads headings outside code fences only', () => {
    expect([...markdownHeadings('# One\n```\n# not a heading\n```\n## Two ##\ntext')]).toEqual(['one', 'two']);
  });

  it('a page that refers to itself is reported', () => {
    const issues = validateAgainstOntology({
      ontology: OntologySchema.parse({ version: 1, relations: { depends_on: {} } }),
      frontmatter: { page_type: 'note', properties: {}, relations: [{ rel: 'depends_on', to: 'wiki/a.md' }] },
      body: '',
      pagePath: 'wiki/a.md',
      pageId: 'dst_a',
      resolveTarget: () => ({ path: 'wiki/a.md', page_type: 'note' }),
    });
    expect(issues[0]?.code).toBe('RELATION_TO_SELF');
  });
});

describe('graph and live validation', () => {
  it('lists pages and their typed relations, related links, supersedes and wikilinks', async () => {
    const { service, create } = await setup();
    await create({ page_path: 'wiki/default/auth-decision.md', title: 'Auth decision', page_type: 'decision' });
    await create({
      page_path: 'wiki/default/token-spec.md',
      title: 'Token spec',
      page_type: 'spec',
      relations: [{ rel: 'implements', to: 'wiki/default/auth-decision.md' }],
      content_markdown: 'See [[default/auth-decision|the decision]] and [[default/missing-page]].',
    });
    const graph = await service.getGraph(agent);
    // New wikis come with a starter wiki/index.md.
    expect(graph.nodes.map((n) => n.path).sort()).toEqual(['wiki/default/auth-decision.md', 'wiki/default/token-spec.md', 'wiki/index.md']);
    expect(graph.edges).toEqual(
      expect.arrayContaining([
        { source: 'wiki/default/token-spec.md', target: 'wiki/default/auth-decision.md', kind: 'relation', rel: 'implements' },
        { source: 'wiki/default/token-spec.md', target: 'wiki/default/auth-decision.md', kind: 'wikilink' },
      ]),
    );
    expect(graph.unresolved).toEqual([{ source: 'wiki/default/token-spec.md', target: 'default/missing-page', kind: 'wikilink' }]);
  });

  it('never shows pages or links from workspaces the caller cannot read', async () => {
    const { service, create } = await setup();
    await create({ page_path: 'wiki/secret/plan.md', title: 'Plan', workspace: 'secret', page_type: 'spec', content_markdown: 'x' });
    await create({
      page_path: 'wiki/default/notes.md',
      title: 'Notes',
      page_type: 'note',
      content_markdown: 'Mentions [[secret/plan]].',
    });
    const scoped: AuthPrincipal = { ...agent, workspaces: ['default'] };
    const graph = await service.getGraph(scoped);
    expect(graph.nodes.map((n) => n.path)).not.toContain('wiki/secret/plan.md');
    expect(graph.nodes.map((n) => n.path)).toContain('wiki/default/notes.md');
    expect(graph.edges).toEqual([]);
    expect(graph.unresolved).toEqual([]);
  });

  it('validates a draft without writing it', async () => {
    const { service, create } = await setup();
    await create({ page_path: 'wiki/default/guide.md', title: 'Guide', page_type: 'guide', content_markdown: 'g' });
    const res = await service.validatePage(agent, {
      page_path: 'wiki/default/new-decision.md',
      page_type: 'decision',
      properties: { decision_status: 'maybe', decided_on: '2026-12-15' },
      relations: [
        { rel: 'decided_in', to: 'wiki/default/guide.md' },
        { rel: 'no_such_rel', to: 'wiki/default/guide.md' },
      ],
    });
    expect(res.has_ontology).toBe(true);
    expect(res.issues.map((i) => i.code).sort()).toEqual(['RELATION_TARGET_WRONG_TYPE', 'UNKNOWN_RELATION', 'WRONG_PROPERTY_TYPE']);
    const graph = await service.getGraph(agent);
    expect(graph.nodes.map((n) => n.path)).not.toContain('wiki/default/new-decision.md');
    const clean = await service.validatePage(agent, { page_type: 'decision', properties: { decision_status: 'accepted' } });
    expect(clean.issues).toEqual([]);
  });
});
