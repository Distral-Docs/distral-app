import { describe, expect, it } from 'vitest';
import { importers } from '@distral/core';

const { fetchNotionWorkspace, planImport, readExport, SourceTree, ImportApiError } = importers;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

const ID = {
  home: '11111111-1111-4111-8111-111111111111',
  setup: '22222222-2222-4222-8222-222222222222',
  tasks: '33333333-3333-4333-8333-333333333333',
  write: '44444444-4444-4444-8444-444444444444',
  ship: '55555555-5555-4555-8555-555555555555',
  column: '66666666-6666-4666-8666-666666666666',
  archived: '77777777-7777-4777-8777-777777777777',
  ada: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};

const t = (content: string, annotations: Record<string, boolean> = {}, link?: string) => ({
  type: 'text',
  text: { content, link: link ? { url: link } : null },
  annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default', ...annotations },
  plain_text: content,
  href: link ?? null,
});
const block = (id: string, type: string, data: Record<string, unknown>, hasChildren = false) => ({
  object: 'block',
  id,
  type,
  has_children: hasChildren,
  archived: false,
  [type]: data,
});
const page = (id: string, title: string, parent: Record<string, unknown>, extra: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => ({
  object: 'page',
  id,
  url: `https://www.notion.so/${title.replace(/\s/g, '-')}-${id.replace(/-/g, '')}`,
  created_time: '2023-03-01T09:00:00.000Z',
  last_edited_time: '2024-02-10T16:30:00.000Z',
  created_by: { object: 'user', id: ID.ada },
  archived: false,
  in_trash: false,
  parent,
  properties: { title: { id: 'title', type: 'title', title: [t(title)] }, ...props },
  ...extra,
});
const row = (id: string, title: string, status: string, tags: string[], due: string) =>
  page(id, title, { type: 'database_id', database_id: ID.tasks }, {}, {
    Name: { id: 'title', type: 'title', title: [t(title)] },
    Status: { id: 's', type: 'status', status: { name: status } },
    Tags: { id: 'g', type: 'multi_select', multi_select: tags.map((name) => ({ name })) },
    Due: { id: 'd', type: 'date', date: { start: due, end: null } },
    Owner: { id: 'o', type: 'people', people: [{ object: 'user', id: ID.ada, name: 'Ada Lovelace' }] },
  });

function fakeNotion() {
  const calls: string[] = [];
  let rateLimited = false;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const list = (results: unknown[]) => ({ object: 'list', results, has_more: false, next_cursor: null });
  const children: Record<string, unknown[]> = {
    [ID.home]: [
      block('b1', 'heading_1', { rich_text: [t('Welcome')], is_toggleable: false }),
      block('b2', 'paragraph', {
        rich_text: [
          t('Read the '),
          t('setup guide', { bold: true }),
          t(' first, then '),
          { type: 'mention', mention: { type: 'page', page: { id: ID.setup } }, plain_text: 'Setup guide', href: `https://www.notion.so/${ID.setup.replace(/-/g, '')}`, annotations: {} },
          t(' and the '),
          t('style guide', { italic: true }, 'https://example.com/style'),
          t('. Use '),
          t('npm *run*', { code: true }),
          t('.'),
        ],
      }),
      block('b3', 'bulleted_list_item', { rich_text: [t('Laptop')] }, true),
      block('b4', 'bulleted_list_item', { rich_text: [t('Accounts')] }),
      block('b5', 'numbered_list_item', { rich_text: [t('Clone')] }),
      block('b6', 'numbered_list_item', { rich_text: [t('Build')] }),
      block('b7', 'to_do', { rich_text: [t('Say hello')], checked: true }),
      block('b8', 'callout', { rich_text: [t('Ask in #help')], icon: { type: 'emoji', emoji: '💡' } }),
      block('b9', 'code', { rich_text: [t('const x = 1;\nconsole.log(x);')], language: 'javascript', caption: [] }),
      block('b10', 'image', { type: 'file', file: { url: 'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/abc/diagram%20100%.png?X-Amz-Signature=sig', expiry_time: '2026-12-24T02:00:00.000Z' }, caption: [t('Architecture')] }),
      block('b11', 'image', { type: 'external', external: { url: 'https://cdn.example.com/logo.png' }, caption: [] }),
      block('b12', 'image', { type: 'file', file: { url: 'http://169.254.169.254/latest/meta-data', expiry_time: '' }, caption: [t('Sneaky')] }),
      block('b13', 'divider', {}),
      block('b14', 'table', { table_width: 2, has_column_header: true, has_row_header: false }, true),
      block('b15', 'child_page', { title: 'Setup guide' }),
      block('b16', 'child_database', { title: 'Tasks' }),
      block('b17', 'column_list', {}, true),
      block('b18', 'ai_block', {}),
      block('b19', 'table_of_contents', { color: 'default' }),
      block('b20', 'link_to_page', { type: 'page_id', page_id: '99999999-9999-4999-8999-999999999999' }),
    ],
    b3: [block('b3a', 'bulleted_list_item', { rich_text: [t('Install Node')] })],
    b14: [
      block('r1', 'table_row', { cells: [[t('Tool')], [t('Owner')]] }),
      block('r2', 'table_row', { cells: [[t('CI | CD')], [t('Ada')]] }),
    ],
    b17: [block('c1', 'column', {}, true)],
    c1: [block(ID.column, 'child_page', { title: 'In a column' })],
    [ID.setup]: [
      block('s1', 'paragraph', { rich_text: [t('Back to '), t('home', {}, `/${ID.home.replace(/-/g, '')}`), t('.')] }),
      block('s2', 'quote', { rich_text: [t('Measure twice')] }),
    ],
    [ID.column]: [block('k1', 'paragraph', { rich_text: [t('Tucked away.')] })],
    [ID.write]: [block('w1', 'paragraph', { rich_text: [t('Draft the handbook.')] })],
    [ID.ship]: [],
  };
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
    if (u.hostname === 'prod-files-secure.s3.us-west-2.amazonaws.com') {
      expect(new Headers(init?.headers).get('authorization')).toBeNull();
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    }
    if (u.hostname !== 'api.notion.com') throw new Error(`unexpected host ${u.hostname}`);
    const headers = new Headers(init?.headers);
    if (headers.get('authorization') !== 'Bearer secret_test') return json({ object: 'error', status: 401, code: 'unauthorized' }, 401);
    expect(headers.get('notion-version')).toBe('2022-06-28');
    if (u.pathname === '/v1/search') {
      if (!rateLimited) {
        rateLimited = true;
        return json({ object: 'error', status: 429, code: 'rate_limited' }, 429, { 'retry-after': '1' });
      }
      const body = JSON.parse(String(init?.body)) as { start_cursor?: string };
      if (!body.start_cursor) {
        return json({
          object: 'list',
          results: [
            page(ID.home, 'Home', { type: 'workspace', workspace: true }),
            page(ID.setup, 'Setup guide', { type: 'page_id', page_id: ID.home }),
            {
              object: 'database',
              id: ID.tasks,
              url: `https://www.notion.so/${ID.tasks.replace(/-/g, '')}`,
              title: [t('Tasks')],
              created_time: '2023-04-01T09:00:00.000Z',
              last_edited_time: '2024-01-01T09:00:00.000Z',
              created_by: { id: ID.ada },
              parent: { type: 'page_id', page_id: ID.home },
              archived: false,
            },
          ],
          has_more: true,
          next_cursor: 'cursor-2',
        });
      }
      return json(
        list([
          row(ID.write, 'Write docs', 'In progress', ['docs', 'q1'], '2024-03-01'),
          row(ID.ship, 'Ship', 'Done', [], '2024-04-01'),
          page(ID.column, 'In a column', { type: 'block_id', block_id: 'c1' }),
          page(ID.archived, 'Old', { type: 'page_id', page_id: ID.home }, { archived: true }),
        ]),
      );
    }
    const m = u.pathname.match(/^\/v1\/blocks\/([^/]+)\/children$/);
    if (m) return json(list(children[decodeURIComponent(m[1]!)] ?? []));
    if (u.pathname === `/v1/users/${ID.ada}`) return json({ object: 'user', id: ID.ada, name: 'Ada Lovelace', type: 'person' });
    return json({ object: 'error', status: 404 }, 404);
  };
  return { fetch, calls };
}

describe('Notion by API token', () => {
  it('fetches pages, databases and images into a snapshot that imports like an export', async () => {
    const { fetch, calls } = fakeNotion();
    const waits: number[] = [];
    const progress: number[] = [];
    const snapshot = await fetchNotionWorkspace({
      token: 'secret_test',
      fetch,
      sleep: async (ms) => void waits.push(ms),
      onProgress: (p) => progress.push(p.pages),
    });
    expect(waits).toEqual([1000]); // Retry-After honoured once.
    expect(progress.at(-1)).toBe(6);
    expect(calls).not.toContain(`GET /v1/blocks/${ID.archived}/children`);

    const exp = await readExport(new SourceTree(snapshot.build()));
    expect(exp.source).toBe('notion');
    const plan = planImport(exp, { workspace: 'eng' });
    const byTitle = Object.fromEntries(plan.pages.map((p) => [p.title, p]));
    expect(plan.pages.map((p) => p.path).sort()).toEqual([
      'wiki/eng/home.md',
      'wiki/eng/home/in-a-column.md',
      'wiki/eng/home/setup-guide.md',
      'wiki/eng/home/tasks.md',
      'wiki/eng/home/tasks/ship.md',
      'wiki/eng/home/tasks/write-docs.md',
    ]);

    const home = byTitle['Home']!;
    expect(home.body).toContain('# Welcome');
    expect(home.body).toContain('Read the **setup guide** first, then [[wiki/eng/home/setup-guide.md|Setup guide]]');
    expect(home.body).toContain('[*style guide*](https://example.com/style)');
    expect(home.body).toContain('`npm *run*`');
    expect(home.body).toContain('- Laptop\n  - Install Node\n- Accounts');
    expect(home.body).toContain('1. Clone\n2. Build');
    expect(home.body).toContain('- [x] Say hello');
    expect(home.body).toContain('> [!tip]\n> Ask in #help');
    expect(home.body).toContain('```javascript\nconst x = 1;\nconsole.log(x);\n```');
    expect(home.body).toContain('![Architecture](distral-import:asset:');
    expect(home.body).toContain('![](https://cdn.example.com/logo.png)');
    expect(home.body).toContain('*Image not imported: Sneaky*');
    expect(home.body).toContain('| Tool | Owner |\n| --- | --- |\n| CI \\| CD | Ada |');
    expect(home.body).toContain('[[wiki/eng/home/in-a-column.md|In a column]]');
    // A link to a page the integration can't see keeps its text and no link.
    expect(home.body).toMatch(/\n\nLinked page$/);
    expect(home).toMatchObject({ author: 'Ada Lovelace', createdAt: '2023-03-01T09:00:00.000Z', updatedAt: '2024-02-10T16:30:00.000Z' });
    expect(home.sources.map((s) => s.url ?? s.ref ?? s)).toEqual(expect.arrayContaining([expect.stringContaining('notion.so/Home-')]));
    expect(plan.assets).toHaveLength(1);
    expect(calls.filter((c) => c.includes('169.254'))).toEqual([]);

    expect(byTitle['Setup guide']!.body).toContain('Back to [[wiki/eng/home.md|home]].');
    expect(byTitle['Setup guide']!.body).toContain('> Measure twice');

    const tasks = byTitle['Tasks']!;
    expect(tasks.body).toContain('| Name | Status | Tags | Due | Owner |');
    expect(tasks.body).toContain('[[wiki/eng/home/tasks/write-docs.md|Write docs]] | In progress | docs, q1 | 2024-03-01 | Ada Lovelace |');
    const write = byTitle['Write docs']!;
    expect(write.tags).toEqual(expect.arrayContaining(['docs', 'q1']));
    expect(write.properties).toMatchObject({ Status: 'In progress', Due: '2024-03-01', Owner: ['Ada Lovelace'], notion_page_id: ID.write });

    const messages = plan.report.issues.map((i) => i.message).join('\n');
    expect(messages).toContain('"ai_block"');
    expect(messages).toContain("wasn't stored by Notion");
    expect(messages).not.toContain('table_of_contents');
  });

  it('says plainly when the token is refused or nothing is shared', async () => {
    const { fetch } = fakeNotion();
    await expect(fetchNotionWorkspace({ token: 'wrong', fetch, sleep: async () => {} })).rejects.toThrow(/didn't accept the token/);
    const empty = async () => new Response(JSON.stringify({ object: 'list', results: [], has_more: false, next_cursor: null }), { status: 200 });
    await expect(fetchNotionWorkspace({ token: 'secret_test', fetch: empty })).rejects.toThrow(ImportApiError);
    await expect(fetchNotionWorkspace({ token: 'secret_test', fetch: empty })).rejects.toThrow(/Connections/);
  });
});
