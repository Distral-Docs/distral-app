/**
 * Regressions first found by the simulated company in e2e/simulation. Each test
 * is the smallest version of something a person or an assistant ran into there.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { AuthorizationError, ConflictError, type AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  ProposalService,
  SqliteSearchIndex,
  TopicRouter,
  captureBrainstorm,
} from '@distral/core';

const git = promisify(execFile);
const tempDirs: string[] = [];

afterAll(async () => {
  while (tempDirs.length > 0) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

const human: AuthPrincipal = {
  subject: 'maya@example.com',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'session',
  actorType: 'human',
};
const basis = { mode: 'user_directed' as const, user_intent_summary: 'Simulated work' };
const by = { actor: 'maya@example.com', client: 'test', authorization_basis: basis };

async function setup(dir?: string) {
  if (!dir) {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-findings-'));
    tempDirs.push(dir);
  }
  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const knowledge = new KnowledgeService({ store, index, audit: new AuditStore(index.db) });
  await knowledge.init();
  const proposals = new ProposalService({ db: index.db, knowledge });
  proposals.init();
  const router = new TopicRouter({ store, index, policy: knowledge.policy });
  const create = (page_path: string, content_markdown = 'Text.', extra: object = {}) =>
    knowledge.createPage(human, { ...by, page_path, title: page_path, content_markdown, ...extra });
  const read = (page_path: string) => knowledge.readPage(human, { page_path });
  const move = async (page_path: string, new_path: string) =>
    knowledge.movePage(human, { ...by, page_path, new_path, expected_revision: (await read(page_path)).revision });
  const remove = async (page_path: string) =>
    knowledge.deletePage(human, { ...by, page_path, expected_revision: (await read(page_path)).revision });
  const suggest = async (page_path: string, content_markdown: string, extra: object = {}) =>
    proposals.proposeChange(human, { ...by, operation: 'update', page_path, content_markdown, ...extra });
  const approve = (id: string) =>
    proposals.resolveProposal(human, { proposal_id: id, action: 'approve', actor: by.actor, client: by.client });
  return { dir, store, index, knowledge, proposals, router, create, read, move, remove, suggest, approve };
}

describe.concurrent('page ids', () => {
  it('gives a new page at a moved page’s old address its own id', async () => {
    const w = await setup();
    const first = await w.create('wiki/product/payments.md');
    await w.move('wiki/product/payments.md', 'wiki/product/billing.md');
    const second = await w.create('wiki/product/payments.md');
    expect(second.page_id).not.toBe(first.page_id);
    expect((await w.read('wiki/product/billing.md')).page_id).toBe(first.page_id);
  });

  it('never reuses the id of a page in the trash, and both pages can exist', async () => {
    const w = await setup();
    const old = await w.create('wiki/product/faq.md', 'Old.');
    const { trash_path } = await w.remove('wiki/product/faq.md');
    const fresh = await w.create('wiki/product/faq.md', 'New.');
    expect(fresh.page_id).not.toBe(old.page_id);
    const back = await w.knowledge.restorePage(human, { ...by, trash_path, restore_to: 'wiki/product/faq-old.md' });
    expect(back.page_id).toBe(old.page_id);
    expect((await w.read('wiki/product/faq.md')).content_markdown).toContain('New.');
  });

  it('restores a page beside one that took its id in an older version', async () => {
    const w = await setup();
    const old = await w.create('wiki/product/faq.md', 'Old.');
    const { trash_path } = await w.remove('wiki/product/faq.md');
    // What 0.19.0 and earlier left behind: a live page with the trashed page's id.
    const raw = (await fs.readFile(path.join(w.store.repoDir, trash_path), 'utf8')).replace(/^deleted_.*\n/gm, '');
    await w.store.commitFilesAtomic([{ relPath: 'wiki/product/faq.md', content: raw }], {
      operation: 'create', summary: 'x', actor: 'x', client: 'x', pageIds: [old.page_id],
    });
    await w.knowledge.rebuildIndex();
    const back = await w.knowledge.restorePage(human, { ...by, trash_path, restore_to: 'wiki/product/faq-old.md' });
    expect(back.page_id).not.toBe(old.page_id);
  });

  it('works for names in any script and for very short names', async () => {
    const w = await setup();
    const paths = ['wiki/eng/船.md', 'wiki/eng/港.md', 'wiki/a.md', 'wiki/船.md', 'wiki/x/y-z.md', 'wiki/x_y-z.md', 'wiki/-/-.a.md'];
    const ids = [];
    for (const p of paths) ids.push((await w.create(p)).page_id);
    expect(new Set(ids).size).toBe(paths.length);
    for (const [i, p] of paths.entries()) expect((await w.read(p)).page_id).toBe(ids[i]);
  });
});

describe.concurrent('the folder decides the workspace', () => {
  const lena: AuthPrincipal = { ...human, subject: 'lena@example.com', workspaces: ['sales'] };

  it('files a page under its folder, whatever the request called it', async () => {
    const w = await setup();
    await w.create('wiki/product/pricing.md', 'Text.', { workspace: 'sales' });
    expect((await w.read('wiki/product/pricing.md')).frontmatter.workspace).toBe('product');
    await w.create('wiki/loose.md', 'Text.', { workspace: 'sales' });
    expect((await w.read('wiki/loose.md')).frontmatter.workspace).toBe('sales');
  });

  it('refuses a create, suggestion or capture into a folder the writer has no access to', async () => {
    const w = await setup();
    const input = { ...by, page_path: 'wiki/engineering/lena.md', title: 'Lena', workspace: 'sales', content_markdown: 'Hi.' };
    await expect(w.knowledge.createPage(lena, input)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(w.proposals.proposeChange(lena, { ...input, operation: 'create' })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(
      captureBrainstorm(w, lena, {
        topic: 'Lena', summary: 'A long enough summary of a chat about the engineering folder.',
        page_path: 'wiki/engineering/lena.md', workspace: 'sales', authorization_basis: basis,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe.concurrent('text in other languages', () => {
  it('finds Japanese, Thai and accented words', async () => {
    const w = await setup();
    await w.create('wiki/sales/yokohama.md', '横浜の代理店と話しました。手数料は十五パーセントです。');
    await w.create('wiki/sales/bangkok.md', 'ค่าธรรมเนียมการจองเรือในกรุงเทพ');
    await w.create('wiki/sales/hamburg.md', 'Der Schlüssel für das Boot liegt im Büro.');
    const search = async (query: string) =>
      (await w.knowledge.searchKnowledge(human, { query })).hits.map((h) => h.page_path);
    expect(await search('手数料')).toEqual(['wiki/sales/yokohama.md']);
    expect(await search('代理店 横浜')).toEqual(['wiki/sales/yokohama.md']);
    expect(await search('ธรรมเนียม')).toEqual(['wiki/sales/bangkok.md']);
    expect(await search('Schlüssel')).toEqual(['wiki/sales/hamburg.md']);
    expect(await search('schlussel')).toEqual(['wiki/sales/hamburg.md']);
  });

  it('routes a Japanese chat to its own page and names it after the topic', async () => {
    const w = await setup();
    await w.create('wiki/sales/hamburg-leads.md', 'Leads from the Hamburg boat fair. 横浜 was mentioned once.');
    const route = (topic: string, summary: string) =>
      w.router.suggest(human, { topic, summary, workspace: 'sales' });
    const first = await route('横浜の代理店', '横浜の代理店と手数料について話しました。');
    expect(first.recommended_action).toBe('create_new');
    expect(first.suggested_new_path).toBe('wiki/sales/横浜の代理店.md');
    await w.create(first.suggested_new_path, '横浜の代理店と手数料について話しました。', { title: '横浜の代理店' });
    const again = await route('横浜の代理店の手数料', '横浜の代理店の手数料が決まりました。');
    expect(again.candidates[0]?.page_path).toBe('wiki/sales/横浜の代理店.md');
    expect(again.recommended_action).not.toBe('create_new');
  });
});

describe.concurrent('links', () => {
  it('follows links to a heading, and leaves links shown as code alone', async () => {
    const w = await setup();
    await w.create('wiki/product/payments.md', '## Fees\n\nBack to [[product/payments#fees]].');
    await w.create(
      'wiki/product/app.md',
      'See [[product/payments#fees|the fees]].\n\n```sh\nif [[ -f x ]]; then echo "[[product/payments]]"; fi\n```\n\nWrite `[[product/payments]]` to link.',
    );
    const before = await w.knowledge.getGraph(human);
    expect(before.unresolved).toEqual([]);
    expect(before.edges).toContainEqual({ source: 'wiki/product/app.md', target: 'wiki/product/payments.md', kind: 'wikilink' });
    expect((await w.read('wiki/product/payments.md')).backlinks.map((b) => b.source_path)).toContain('wiki/product/app.md');

    await w.move('wiki/product/payments.md', 'wiki/engineering/payments.md');
    const app = (await w.read('wiki/product/app.md')).content_markdown;
    expect(app).toContain('[[engineering/payments#fees|the fees]]');
    expect(app).toContain('echo "[[product/payments]]"');
    expect(app).toContain('`[[product/payments]]`');
    expect((await w.read('wiki/engineering/payments.md')).content_markdown).toContain('[[engineering/payments#fees]]');
    expect((await w.knowledge.getGraph(human)).unresolved).toEqual([]);
  });
});

describe.concurrent('suggestions that wait while the page changes', () => {
  const body = '# App\n\n## Login\n\nBy email.\n\n## Offline\n\nNot yet.\n\n## See also\n\n[[product/faq]]\n';

  it('approves two suggestions for different sections one after the other', async () => {
    const w = await setup();
    await w.create('wiki/product/app.md', body, { tags: ['app'] });
    const one = await w.suggest('wiki/product/app.md', body.replace('By email.', 'By code.'), { tags: ['app', 'login'] });
    const two = await w.suggest('wiki/product/app.md', body.replace('Not yet.', 'For a day.'), { tags: ['app', 'offline'] });
    await w.approve(one.id);
    const done = await w.approve(two.id);
    const page = await w.read('wiki/product/app.md');
    expect(page.content_markdown).toContain('By code.');
    expect(page.content_markdown).toContain('For a day.');
    expect(page.frontmatter.tags).toEqual(['app', 'login', 'offline']);
    expect(done.proposed_markdown.trim()).toBe(page.content_markdown.trim());
  });

  it('approves a suggestion after the page and a page it links to have moved', async () => {
    const w = await setup();
    await w.create('wiki/product/faq.md');
    await w.create('wiki/product/app.md', body);
    const waiting = await w.suggest('wiki/product/app.md', body.replace('Not yet.', 'For a day.').replace('[[product/faq]]', '[[product/faq]] and [[product/app#login]]'));
    await w.move('wiki/product/app.md', 'wiki/apps/captain.md');
    await w.move('wiki/product/faq.md', 'wiki/support/faq.md');
    await w.approve(waiting.id);
    const text = (await w.read('wiki/apps/captain.md')).content_markdown;
    expect(text).toContain('For a day.');
    expect(text).toContain('[[support/faq]] and [[apps/captain#login]]');
  });

  it('still refuses when both changed the same text', async () => {
    const w = await setup();
    await w.create('wiki/product/app.md', body);
    const one = await w.suggest('wiki/product/app.md', body.replace('By email.', 'By code.'));
    const two = await w.suggest('wiki/product/app.md', body.replace('By email.', 'By passkey.'));
    await w.approve(one.id);
    await expect(w.approve(two.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await w.read('wiki/product/app.md')).content_markdown).toContain('By code.');
  });

  it('lists what clashes, then saves the text a person chose for each', async () => {
    const w = await setup();
    await w.create('wiki/product/app.md', body);
    const one = await w.suggest('wiki/product/app.md', body.replace('By email.', 'By code.').replace('Not yet.', 'For a day.'));
    const two = await w.suggest(
      'wiki/product/app.md',
      body.replace('By email.', 'By passkey.').replace('Not yet.', 'For a week.').replace('[[product/faq]]', 'The FAQ.'),
    );
    await w.approve(one.id);
    const refused: ConflictError = await w.approve(two.id).then(
      () => { throw new Error('should clash'); },
      (err) => err,
    );
    const details = refused.details as unknown as { current_revision: string; clashes: unknown[] };
    expect(details.clashes).toEqual([
      { section_heading: 'Login', current: 'By code.', suggested: 'By passkey.' },
      { section_heading: 'Offline', current: 'For a day.', suggested: 'For a week.' },
    ]);
    expect(refused.message).not.toMatch(/revision/i);
    expect((await w.read('wiki/product/app.md')).content_markdown).toContain('By code.');

    const settle = (clash_texts: string[], clash_revision = details.current_revision) =>
      w.proposals.resolveProposal(human, { proposal_id: two.id, action: 'approve', actor: by.actor, client: by.client, clash_texts, clash_revision });
    // Choices made against an older page, or for a different number of clashes, are never saved.
    await expect(settle(['By code.', 'For a week.'], one.base_revision!)).rejects.toBeInstanceOf(ConflictError);
    await expect(settle(['By code.'])).rejects.toBeInstanceOf(ConflictError);

    const done = await settle(['By code.', 'For three days.']);
    const text = (await w.read('wiki/product/app.md')).content_markdown;
    expect(done.status).toBe('approved');
    expect(text.trim()).toBe(
      body.replace('By email.', 'By code.').replace('Not yet.', 'For three days.').replace('[[product/faq]]', 'The FAQ.').trim(),
    );
  });

  it('never saves the markers of a suggestion that arrived with a clash in it', async () => {
    const w = await setup();
    const { revision } = await w.create('wiki/product/app.md', body);
    await w.approve((await w.suggest('wiki/product/app.md', body.replace('By email.', 'By code.'))).id);
    const late = await w.suggest('wiki/product/app.md', body.replace('By email.', 'By passkey.'), { expected_revision: revision });
    expect(late.conflicts).toHaveLength(1);
    const refused: ConflictError = await w.approve(late.id).then(
      () => { throw new Error('should clash'); },
      (err) => err,
    );
    const details = refused.details as unknown as { current_revision: string; clashes: unknown[] };
    expect(details.clashes).toEqual([{ section_heading: 'Login', current: 'By code.', suggested: 'By passkey.' }]);
    await w.proposals.resolveProposal(human, {
      proposal_id: late.id, action: 'approve', actor: by.actor, client: by.client,
      clash_texts: ['By passkey.'], clash_revision: details.current_revision,
    });
    expect((await w.read('wiki/product/app.md')).content_markdown.trim()).toBe(body.replace('By email.', 'By passkey.').trim());
  });

  it('leaves a page that shows Git conflict markers alone', async () => {
    const w = await setup();
    const git = '# Merging\n\n```\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n```\n\nOne.\n';
    await w.create('wiki/product/git.md', git);
    const edit = await w.suggest('wiki/product/git.md', git.replace('One.', 'Two.'));
    await w.approve(edit.id);
    expect((await w.read('wiki/product/git.md')).content_markdown).toContain('<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch');
  });

  it('keeps Japanese sections apart when merging', async () => {
    const w = await setup();
    const jp = '## 料金\n\n十五パーセント。\n\n## 天気\n\n風が強い日は中止。\n';
    await w.create('wiki/sales/jp.md', jp);
    const one = await w.suggest('wiki/sales/jp.md', jp.replace('十五', '二十'));
    const two = await w.suggest('wiki/sales/jp.md', `## 予約\n\n電話のみ。\n\n${jp}`);
    await w.approve(one.id);
    await w.approve(two.id);
    const text = (await w.read('wiki/sales/jp.md')).content_markdown;
    for (const part of ['電話のみ。', '二十パーセント。', '風が強い日は中止。']) expect(text).toContain(part);
  });

  it('approves a link and a supersede after a move, but not a supersede of rewritten text', async () => {
    const w = await setup();
    for (const p of ['a', 'b', 'c', 'd']) await w.create(`wiki/log/${p}.md`);
    const propose = (operation: 'link' | 'supersede', source_path: string, target_path: string) =>
      w.proposals.proposeChange(human, { ...by, operation, source_path, target_path, decision_summary: 'Newer', rationale: 'Newer' });
    const link = await propose('link', 'wiki/log/a.md', 'wiki/log/b.md');
    const fine = await propose('supersede', 'wiki/log/a.md', 'wiki/log/b.md');
    const stale = await propose('supersede', 'wiki/log/c.md', 'wiki/log/d.md');
    await w.move('wiki/log/a.md', 'wiki/log/a2.md');
    await w.approve(link.id);
    await w.approve(fine.id);
    expect((await w.read('wiki/log/b.md')).frontmatter.superseded_by).toBe('wiki/log/a2.md');
    await w.knowledge.updatePage(human, {
      ...by, page_path: 'wiki/log/d.md', content_markdown: 'Rewritten.', expected_revision: (await w.read('wiki/log/d.md')).revision,
    });
    await expect(w.approve(stale.id)).rejects.toBeInstanceOf(ConflictError);
  });
});

describe.concurrent('history', () => {
  it('follows a page through a move, the trash and back, and never into another page', async () => {
    const w = await setup();
    await w.create('wiki/product/faq.md', 'An earlier page at this address.');
    await w.remove('wiki/product/faq.md');
    const created = await w.create('wiki/product/faq.md', 'One.');
    const moved = await w.move('wiki/product/faq.md', 'wiki/support/質問.md');
    const gone = await w.remove('wiki/support/質問.md');
    const back = await w.knowledge.restorePage(human, { ...by, trash_path: gone.trash_path });
    const twin = await w.create('wiki/support/twin.md', 'One.');

    const list = (pagePath: string, limit = 10) =>
      w.store.listRevisions({ pagePath, limit }).then((r) => r.map((x) => x.commitSha));
    const all = [back.revision, gone.revision, moved.revision, created.revision];
    expect(await list('wiki/support/質問.md')).toEqual(all);
    expect(await list('wiki/support/質問.md', 2)).toEqual(all.slice(0, 2));
    expect(await list('wiki/support/twin.md')).toEqual([twin.revision]);
    const [latest] = await w.store.listRevisions({ pagePath: 'wiki/support/質問.md' });
    expect(latest!.changedFiles).toContain('wiki/support/質問.md');
  });
});

describe.concurrent('after the server was killed', () => {
  it('indexes a page that was committed but never indexed, and forgets one that is gone', async () => {
    const w = await setup();
    await w.create('wiki/log/kept.md');
    await w.create('wiki/log/lost.md');
    w.index.removePage('wiki/log/lost.md');
    await w.create('wiki/log/ghost.md');
    await git('git', ['-C', w.store.repoDir, 'rm', '-q', 'wiki/log/ghost.md']);
    await git('git', ['-C', w.store.repoDir, 'commit', '-q', '-m', 'gone']);
    w.index.close();
    const again = await setup(w.dir);
    const paths = again.index.listIndexedPages(['*']).map((p) => p.path);
    expect(paths).toContain('wiki/log/lost.md');
    expect(paths).not.toContain('wiki/log/ghost.md');
  });

  it('undoes a half-written change, clears Git’s lock, and keeps edits made by hand', async () => {
    const w = await setup();
    await w.create('wiki/log/page.md', 'Committed.');
    await w.create('wiki/log/mine.md', 'Committed.');
    w.index.close();
    const file = (p: string) => path.join(w.store.repoDir, p);
    const committed = await fs.readFile(file('wiki/log/page.md'), 'utf8');
    await fs.writeFile(file('wiki/log/page.md'), committed.replace('Committed.', 'Half.'));
    await fs.mkdir(file('wiki/new'), { recursive: true });
    await fs.writeFile(file('wiki/new/page.md'), committed);
    await fs.writeFile(file('.git/distral-writing.json'), JSON.stringify(['wiki/log/page.md', 'wiki/new/page.md']));
    await fs.writeFile(file('.git/index.lock'), '');
    await fs.appendFile(file('wiki/log/mine.md'), '\nBy hand.\n');

    const again = await setup(w.dir);
    expect(await fs.readFile(file('wiki/log/page.md'), 'utf8')).toBe(committed);
    await expect(fs.access(file('wiki/new'))).rejects.toThrow();
    expect((await again.read('wiki/log/mine.md')).content_markdown).toContain('By hand.');
    await again.create('wiki/log/next.md');
    await expect(fs.access(file('.git/distral-writing.json'))).rejects.toThrow();
  });
});

describe.concurrent('questions in whole sentences', () => {
  it('looks for what the question is about, not for its small words', async () => {
    const { create, index } = await setup();
    const search = async (query: string) =>
      (await index.search({ query, allowedWorkspaces: ['*'] })).map((h) => h.page_path).filter((p) => p !== 'wiki/index.md');
    await create('wiki/product/idea.md', '# Idea\n\nHow do I do this over and over? I do it in the evening.');
    await create('wiki/docs/jobs.md', '# Jobs\n\nCreate a job with POST.');
    await create('wiki/docs/retries.md', '# Retries\n\nFive attempts.');
    expect((await search('how do I create a job over the API'))[0]).toBe('wiki/docs/jobs.md');
    expect((await search('can you please tell me what it was that we all once said about how many retries there are'))[0]).toBe('wiki/docs/retries.md');
    // A question of nothing but small words still finds the page that has them.
    expect((await search('how do I do it'))[0]).toBe('wiki/product/idea.md');
  });

  it('puts a replacement before the pages it replaced', async () => {
    const { knowledge, create, read, index } = await setup();
    // The older a page is here, the better it matches.
    await create('wiki/d/redis.md', '# Redis jobs\n\nRedis jobs. Redis jobs. Where Redis jobs live.');
    await create('wiki/d/postgres.md', '# Postgres\n\nRedis jobs moved to a table in the database that we already had for other reasons.');
    await create('wiki/d/daily.md', '# One table per day\n\nA long page about tables, days, and space, and how rows are dropped after a while. It mentions jobs.');
    const supersede = async (source_path: string, target_path: string) =>
      knowledge.linkPages(human, { ...by, action: 'supersede', source_path, target_path, expected_revision: (await read(source_path)).revision, target_expected_revision: (await read(target_path)).revision });
    await supersede('wiki/d/postgres.md', 'wiki/d/redis.md');
    await supersede('wiki/d/daily.md', 'wiki/d/postgres.md');
    const hits = await index.search({ query: 'where do redis jobs live', allowedWorkspaces: ['*'] });
    expect(hits.map((h) => h.page_path).filter((p) => p !== 'wiki/index.md')).toEqual(['wiki/d/daily.md', 'wiki/d/postgres.md', 'wiki/d/redis.md']);
  });
});

describe.concurrent('who made a change', () => {
  it('cannot be forged with a line break in a name, a source or a summary', async () => {
    const { knowledge, create } = await setup();
    const forged = 'x\nDistral-User: boss@example.com';
    const page = await create('wiki/default/a.md', 'Text.', {
      actor: forged,
      client: forged,
      change_summary: forged,
      sources: [{ type: 'other', ref: forged }],
    });
    const { trailers } = await knowledge.store.getRevision(page.revision);
    expect(trailers['Distral-User']).toEqual(['maya@example.com']);
  });

  it('names the app a chat was saved from, not its registration id', async () => {
    const { knowledge, proposals, router } = await setup();
    const capture = (principal: AuthPrincipal, topic: string) =>
      captureBrainstorm({ knowledge, proposals, router }, principal, { topic, summary: 'What we talked about, long enough to be worth keeping.', authorization_basis: basis });
    const client = async (revision: string) => (await knowledge.store.getRevision(revision)).trailers['Distral-Client'];
    const app: AuthPrincipal = { ...human, clientId: 'dst_cli_1', authType: 'oauth', actorType: 'agent' };
    expect(await client((await capture({ ...app, clientName: 'Gemini CLI' }, 'Boats')).revision!)).toEqual(['gemini-cli']);
    // An app can't pass for a person in the web app by calling itself that.
    expect(await client((await capture({ ...app, clientName: 'Distral Web UI' }, 'Harbours')).revision!)).toEqual(['dst_cli_1']);
  });
});

describe.concurrent('a chat close to an existing page', () => {
  it('says which page that is when it starts a new one', async () => {
    const { knowledge, proposals, router, create } = await setup();
    await create('wiki/default/pricing.md', '# Pricing\n\nWe charge per job. The first 10,000 jobs a month are free.', { title: 'Pricing' });
    const saved = await captureBrainstorm({ knowledge, proposals, router }, human, { topic: 'Pricing: retries', summary: 'Pricing per job counts each job once. Retries of a job are free.', authorization_basis: basis });
    expect(saved.action_taken).toBe('created');
    expect(saved.similar_pages).toEqual(['wiki/default/pricing.md']);
  });
});
