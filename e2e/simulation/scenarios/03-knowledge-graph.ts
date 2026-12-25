import type { Scenario } from '../lib/world.js';

export const knowledgeGraph: Scenario = {
  id: 'graph',
  title: 'The coding agent links decisions, specs and runbooks',
  async run({ claudeCode, claude, maya }, check) {
    const schema = await claudeCode.must('get_schema');
    check.that('The schema lists the relations and page types an agent may use', schema.ontology?.relations?.depends_on && schema.allowed_page_types.includes('decision'), schema);

    const write = (page_path: string, title: string, content_markdown: string, extra: Record<string, unknown>) =>
      claudeCode.call('create_page', {
        page_path,
        title,
        content_markdown,
        ...extra,
        actor: 'claude-code',
        client: 'claude-code',
        authorization_basis: { mode: 'scoped_task_policy', policy_id: 'coding-agent-docs', task_ref: 'HAR-12' },
      });

    const decision = await write('wiki/engineering/decisions/postgres.md', 'Use Postgres for bookings', '## Context\n\nBookings need transactions.\n\n## Decision\n\nPostgres.', {
      page_type: 'decision',
      properties: { decision_status: 'accepted', decided_on: '2026-12-01', owner: 'Tomás' },
      sources: [{ type: 'linear_issue', ref: 'HAR-12' }],
    });
    check.that('A decision is saved with typed properties', decision.ok, decision.body);
    const architecture = await write(
      'wiki/engineering/booking-api.md',
      'Booking API',
      'The API that takes bookings. It stores them in [[wiki/engineering/decisions/postgres|Postgres]].\n\n```mermaid\nflowchart LR\n  App --> API\n  API --> DB[(Postgres)]\n```\n',
      { page_type: 'architecture', properties: { system: 'booking-api' }, relations: [{ rel: 'decided_in', to: 'wiki/engineering/decisions/postgres.md' }] },
    );
    check.that('An architecture page with a diagram is saved', architecture.ok, architecture.body);
    const spec = await write('wiki/engineering/seat-holds.md', 'Seat holds', 'Holds live in the [[wiki/engineering/booking-api]] for ten minutes.', {
      page_type: 'spec',
      properties: { spec_status: 'approved' },
      relations: [
        { rel: 'part_of', to: 'wiki/engineering/booking-api.md' },
        // By id: this one survives a move without being rewritten.
        { rel: 'depends_on', to: decision.body.page_id },
      ],
    });
    check.that('A spec that relates to both is saved', spec.ok, spec.body);

    check.that('The schema lists the workspaces in use', (await claudeCode.must('get_schema')).workspaces.some((w: any) => w.slug === 'engineering'));

    // What an agent gets wrong, and what it hears back.
    const wrong = async (claim: string, extra: Record<string, unknown>, code: string) => {
      const res = await write('wiki/engineering/wrong.md', 'Wrong', 'Text.', extra);
      check.that(`${claim} is refused with ${code}`, !res.ok && JSON.stringify(res.body).includes(code), res.body);
    };
    await wrong('An unknown status', { page_type: 'decision', properties: { decision_status: 'yes please' } }, 'PROPERTY');
    await wrong('A relation to a page that does not exist', { relations: [{ rel: 'depends_on', to: 'wiki/engineering/nowhere.md' }] }, 'RELATION_TARGET_MISSING');
    await wrong('A relation to the wrong kind of page', { relations: [{ rel: 'decided_in', to: 'wiki/engineering/booking-api.md' }] }, 'RELATION_TARGET_WRONG_TYPE');
    await wrong('A second "part_of"', { relations: [{ rel: 'part_of', to: 'wiki/engineering/booking-api.md' }, { rel: 'part_of', to: 'wiki/engineering/seat-holds.md' }] }, 'TOO_MANY_RELATIONS');
    const badDiagram = await claudeCode.call('create_page', { page_path: 'wiki/engineering/wrong.md', title: 'Wrong', content_markdown: '```mermaid\nflowchart LR\n  subgraph Dock\n  A --> B\n```', ...claudeCode.because('Draw the flow') });
    check.that('A broken diagram is refused before it is saved', !badDiagram.ok, badDiagram.body);

    const graph = await maya.must('GET', '/api/graph');
    const edge = (source: string, target: string, kind: string, rel?: string) =>
      graph.edges.some((e: any) => e.source === source && e.target === target && e.kind === kind && e.rel === rel);
    check.that('The graph shows the typed relation', edge('wiki/engineering/booking-api.md', 'wiki/engineering/decisions/postgres.md', 'relation', 'decided_in'), graph.edges);
    check.that('It shows a relation given by page id', edge('wiki/engineering/seat-holds.md', 'wiki/engineering/decisions/postgres.md', 'relation', 'depends_on'), graph.edges);
    check.that('It shows the wikilink', edge('wiki/engineering/booking-api.md', 'wiki/engineering/decisions/postgres.md', 'wikilink'), graph.edges);

    // One decision replaces another.
    const old = await claude.must('create_page', { page_path: 'wiki/engineering/decisions/mysql.md', title: 'Use MySQL for bookings', content_markdown: 'We will use MySQL.', page_type: 'decision', ...claude.because('Record the old decision') });
    const newer = await claude.must('read_page', { page_path: 'wiki/engineering/decisions/postgres.md' });
    const superseded = await claude.call('link_pages', {
      action: 'supersede',
      source_path: newer.page_path,
      target_path: old.page_path,
      expected_revision: newer.revision,
      target_expected_revision: old.revision,
      decision_summary: 'Postgres replaces MySQL',
      ...claude.because('Postgres replaced MySQL'),
    });
    check.that('A newer decision can replace an older one', superseded.ok, superseded.body);
    const oldPage = await claude.must('read_page', { page_path: old.page_path });
    check.same('The old decision points to the new one', [oldPage.frontmatter.status, oldPage.superseded_by], ['superseded', newer.page_path]);
    const hit = (await claude.must('search_knowledge', { query: 'MySQL bookings' })).hits.find((h: any) => h.page_path === old.page_path);
    check.same('Search says it was replaced', hit?.superseded_by, newer.page_path);
    const backlinks = (await claude.must('read_page', { page_path: newer.page_path })).backlinks.map((b: any) => b.source_path);
    check.that('The decision lists the pages that rely on it, by path or by id', ['wiki/engineering/booking-api.md', 'wiki/engineering/seat-holds.md'].every((p) => backlinks.includes(p)), backlinks);
  },
};
