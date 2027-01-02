import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import type { AuthPrincipal } from '@distral/shared';
import { AuditStore, GitKnowledgeStore, KnowledgeService, OntologyQuerySchema, ProposalService, SqliteSearchIndex, type ActiveExtension } from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const admin: AuthPrincipal = {
  subject: 'ada',
  clientId: 'web',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
};
const engOnly: AuthPrincipal = { ...admin, subject: 'eve', workspaces: ['eng'] };
const by = { actor: 'ada', client: 'web', authorization_basis: { mode: 'user_directed' as const, user_intent_summary: 'Test' } };
const refs = { owner_page: { type: 'page_ref' }, note: { type: 'string' }, cost: { type: 'number' }, due: { type: 'date' } };

async function setup(ontology: unknown = { version: 1, enforcement: 'reject', types: { spec: { properties: refs } }, relations: { depends_on: { from: ['*'], to: ['*'] } } }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-query-'));
  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const service = new KnowledgeService({ store, index, audit: new AuditStore(index.db) });
  await service.init();
  const state = new DatabaseSync(':memory:');
  const proposals = new ProposalService({ knowledge: service, db: state } as never);
  (proposals as unknown as { init?: () => void }).init?.();
  cleanups.push(async () => {
    index.close();
    state.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'repo', '_schema/ontology.yaml');
  if (ontology) await fs.writeFile(file, YAML.stringify(ontology));
  else await fs.rm(file);
  const create = (page_path: string, title: string, rest: Record<string, unknown> = {}) =>
    service.createPage(admin, { ...by, page_path, title, page_type: 'spec', content_markdown: 'Text.', ...rest } as never);
  const query = (who: AuthPrincipal, input: Record<string, unknown>) => service.queryOntology(who, OntologyQuerySchema.parse(input));
  return { service, proposals, create, query };
}

describe('querying typed properties', () => {
  it('filters, sorts, counts and pages through every match', async () => {
    const { create, query } = await setup();
    await create('wiki/eng/a.md', 'A', { properties: { cost: 9, due: '2027-03-01' } });
    await create('wiki/eng/b.md', 'B', { properties: { cost: 100, due: '2027-01-15' } });
    await create('wiki/eng/c.md', 'C', { tags: ['Late'] });

    const dear = await query(admin, { where: [{ property: 'cost', op: 'gte', value: '9' }], sort_by: 'property:cost', limit: 1 });
    expect(dear).toMatchObject({ total: 2, items: [{ title: 'B' }] });
    const next = await query(admin, { where: [{ property: 'cost', op: 'gte', value: 9 }], sort_by: 'property:cost', limit: 1, offset: 1 });
    expect(next.items.map((i) => i.title)).toEqual(['A']);

    const titles = async (input: Record<string, unknown>) => (await query(admin, { sort_by: 'title', sort_dir: 'asc', ...input })).items.map((i) => i.title);
    expect(await titles({ where: [{ property: 'due', op: 'lt', value: '2027-02-01' }] })).toEqual(['B']);
    expect(await titles({ where: [{ property: 'cost', op: 'exists', value: false }] })).toEqual(['C']);
    expect(await titles({ where: [{ property: 'cost', op: 'neq', value: 9 }] })).toEqual(['B', 'C']);
    expect(await titles({ tags: ['late'] })).toEqual(['C']);
    // Pages without the property come last, whichever way it is sorted.
    expect(await titles({ sort_by: 'property:cost', sort_dir: 'asc' })).toEqual(['A', 'B', 'C']);
    expect(await titles({ sort_by: 'property:cost', sort_dir: 'desc' })).toEqual(['B', 'A', 'C']);

    expect((await query(admin, { group_by: 'property:cost' })).groups).toEqual([
      { value: '(not set)', count: 1 },
      { value: '100', count: 1 },
      { value: '9', count: 1 },
    ]);
    await expect(query(admin, { sort_by: 'cost' })).rejects.toThrow(/property:cost/);
  });

  it('counts, lists and follows only pages the person can read', async () => {
    const { create, query } = await setup();
    await create('wiki/hr/pay.md', 'Secret pay', { properties: { note: 'hidden' } });
    await create('wiki/eng/a.md', 'A', { relations: [{ rel: 'depends_on', to: 'wiki/hr/pay.md' }] });
    await create('wiki/eng/b.md', 'B', { relations: [{ rel: 'depends_on', to: 'wiki/eng/a.md' }] });
    await create('wiki/hr/later.md', 'Secret later', { relations: [{ rel: 'depends_on', to: 'wiki/eng/b.md' }] });

    const all = await query(engOnly, { group_by: 'workspace' });
    expect(all.total).toBe(2);
    expect(all.groups).toEqual([{ value: 'eng', count: 2 }]);

    const walk = await query(engOnly, { mode: 'traverse', from_page: 'wiki/eng/a.md', max_hops: 5 });
    expect(walk.items.map((i) => [i.title, i.hop])).toEqual([['A', 0], ['B', 1]]);
    expect(walk.edges).toEqual([{ from: 'wiki/eng/b.md', to: 'wiki/eng/a.md', rel: 'depends_on' }]);
    expect((await query(admin, { mode: 'traverse', from_page: 'wiki/eng/a.md', max_hops: 5 })).total).toBe(4);
    expect((await query(admin, { mode: 'traverse', from_page: 'wiki/eng/a.md', max_hops: 5, direction: 'outgoing' })).total).toBe(2);

    await expect(query(engOnly, { workspace: 'hr' })).rejects.toThrow();
    await expect(query(engOnly, { mode: 'traverse', from_page: 'wiki/hr/pay.md' })).rejects.toThrow(/can't read it/);
  });
});

describe('moving a page', () => {
  it('follows in properties that hold a page, and leaves the same text in others alone', async () => {
    const { service, create } = await setup();
    const target = await create('wiki/eng/old.md', 'Old');
    await create('wiki/eng/user.md', 'User', { properties: { owner_page: 'wiki/eng/old.md', note: 'wiki/eng/old.md' } });
    await service.movePage(admin, { ...by, page_path: target.page_path, new_path: 'wiki/eng/new.md', expected_revision: target.revision } as never);
    const { frontmatter } = await service.readPage(admin, { page_path: 'wiki/eng/user.md' });
    expect(frontmatter.properties).toEqual({ owner_page: 'wiki/eng/new.md', note: 'wiki/eng/old.md' });
  });
});

describe('typed fields in a proposal', () => {
  it('are checked when proposed and written when approved', async () => {
    const { service, proposals, create } = await setup();
    await create('wiki/eng/base.md', 'Base');
    const page = { ...by, operation: 'create' as const, page_path: 'wiki/eng/next.md', title: 'Next', page_type: 'spec' as const, content_markdown: 'Text.' };
    await expect(proposals.proposeChange(admin, { ...page, properties: { cost: 'many' } })).rejects.toMatchObject({ code: 'ONTOLOGY_VIOLATION' });
    await expect(proposals.proposeChange(admin, { ...page, relations: [{ rel: 'made_up', to: 'wiki/eng/base.md' }] })).rejects.toMatchObject({ code: 'ONTOLOGY_VIOLATION' });

    const made = await proposals.proposeChange(admin, {
      ...page,
      properties: { cost: 3 },
      relations: [{ rel: 'depends_on', to: 'wiki/eng/base.md' }],
      code_paths: ['src/**'],
    });
    await proposals.resolveProposal(admin, { proposal_id: made.id, action: 'approve', actor: 'ada', client: 'web' } as never);
    const first = await service.readPage(admin, { page_path: page.page_path });
    expect(first.frontmatter).toMatchObject({ properties: { cost: 3 }, relations: [{ rel: 'depends_on' }], code_paths: ['src/**'] });

    // A proposal that doesn't name them keeps them.
    const edit = await proposals.proposeChange(admin, { ...by, operation: 'update', page_path: page.page_path, content_markdown: 'New text.' });
    await proposals.resolveProposal(admin, { proposal_id: edit.id, action: 'approve', actor: 'ada', client: 'web' } as never);
    expect((await service.readPage(admin, { page_path: page.page_path })).frontmatter).toMatchObject({ properties: { cost: 3 }, code_paths: ['src/**'] });
  });
});

describe('what extensions add', () => {
  const pack = (workspaces: string[]): ActiveExtension =>
    ({
      id: 'acme.pack',
      workspaces,
      granted_permissions: [],
      manifest: {
        contributes: {
          templates: [{ name: 'adr', title: 'ADR', page_type: 'decision', markdown: '# {{title}}\n' }],
          ontology: {
            types: {
              spec: { properties: { cost: { type: 'string' }, risk: { type: 'enum', values: ['low', 'high'] } }, required_properties: ['risk'], required_sections: ['Risk'], additional_properties: false },
            },
            relations: { caused_by: { from: ['*'], to: ['*'] } },
          },
        },
      },
    }) as never;
  const switchOn = (service: KnowledgeService, ext: ActiveExtension) =>
    service.useExtensions((ws) => (!ws || ext.workspaces.includes('*') || ext.workspaces.includes(ws) ? [ext] : []));

  it('counts only in their spaces, and never changes or requires anything of the wiki’s own', async () => {
    const { service, create } = await setup({
      version: 1,
      enforcement: 'reject',
      types: { spec: { properties: refs, additional_properties: false } },
      relations: {},
    });
    switchOn(service, pack(['eng']));
    await create('wiki/eng/a.md', 'A', { properties: { cost: 2, risk: 'low' } });
    await create('wiki/eng/b.md', 'B');
    await expect(create('wiki/eng/c.md', 'C', { properties: { risk: 'medium' } })).rejects.toMatchObject({ code: 'ONTOLOGY_VIOLATION' });
    await expect(create('wiki/hr/d.md', 'D', { properties: { risk: 'low' } })).rejects.toMatchObject({ code: 'ONTOLOGY_VIOLATION' });

    expect((await service.getSchema(engOnly)).extension_templates).toMatchObject([{ id: 'acme.pack/adr', workspaces: ['eng'] }]);
    const hr = await service.getSchema({ ...admin, workspaces: ['hr'] });
    expect(hr.extension_templates).toEqual([]);
    expect(hr.ontology!.relations).toEqual({});
  });

  it('only warns in a wiki that has no ontology of its own', async () => {
    const { service, create } = await setup(null);
    switchOn(service, pack(['*']));
    const res = await create('wiki/eng/a.md', 'A', { relations: [{ rel: 'anything', to: 'wiki/eng/none.md' }] });
    expect(res.ontology_warnings?.length).toBeGreaterThan(0);
  });
});

describe('finding problems', () => {
  it('lists pages with nearly the same title and links that lead nowhere', async () => {
    const { service, create } = await setup();
    await create('wiki/hr/pay.md', 'Pay');
    await create('wiki/eng/deploy.md', 'Deploy the billing service');
    await create('wiki/eng/deploy-2.md', 'Deploy billing service');
    await create('wiki/eng/notes-1.md', 'Team notes 2026-01-04');
    await create('wiki/eng/notes-2.md', 'Team notes 2026-01-11');
    await create('wiki/eng/links.md', 'Links', { content_markdown: '[[wiki/eng/deploy.md]] [[wiki/eng/gone.md]] [[wiki/hr/pay.md]]' });

    const found = service.findDocProblems(engOnly);
    expect(found.similar_titles.map((s) => s.pages.map((p) => p.page_path).sort())).toEqual([['wiki/eng/deploy-2.md', 'wiki/eng/deploy.md']]);
    // To someone who can't read it, a page looks the same as one that isn't there.
    expect(found.dead_links.map((l) => l.target).sort()).toEqual(['wiki/eng/gone.md', 'wiki/hr/pay.md']);
    expect(service.findDocProblems(admin, { workspace: 'eng' }).dead_links.map((l) => l.target)).toEqual(['wiki/eng/gone.md']);
  });
});
