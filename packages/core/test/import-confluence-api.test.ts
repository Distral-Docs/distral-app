import { describe, expect, it } from 'vitest';
import { importers } from '@distral/core';

const { fetchConfluenceSpace, confluenceSiteOrigin, planImport, readExport, SourceTree } = importers;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);
const SITE = 'https://acme.atlassian.net';
const AUTH = `Basic ${Buffer.from('ada@example.com:atl-token').toString('base64')}`;

const page = (id: string, title: string, parentId: string | null, position: number, storage: string) => ({
  id,
  status: 'current',
  title,
  spaceId: '98306',
  parentId,
  parentType: parentId ? 'page' : null,
  position,
  authorId: 'u-ada',
  ownerId: 'u-ada',
  createdAt: '2022-05-04T10:00:00.000Z',
  version: { number: 7, createdAt: '2024-01-15T12:00:00.000Z', authorId: 'u-lin', message: '' },
  body: { storage: { value: storage, representation: 'storage' } },
  _links: { webui: `/spaces/ENG/pages/${id}/${title.replace(/\s/g, '+')}` },
});

const STORAGE = {
  home:
    '<h1>Engineering</h1><p>Start with <ac:link><ri:page ri:content-title="Onboarding"/><ac:plain-text-link-body><![CDATA[onboarding]]></ac:plain-text-link-body></ac:link> and the <ac:link><ri:page ri:content-title="Runbook"/></ac:link>. Status lives at <a href="https://status.example.com">status</a>.</p>' +
    '<ac:structured-macro ac:name="toc" ac:schema-version="1"/>' +
    '<ac:structured-macro ac:name="info"><ac:rich-text-body><p>On call rotates weekly.</p></ac:rich-text-body></ac:structured-macro>' +
    '<ac:task-list><ac:task><ac:task-id>1</ac:task-id><ac:task-status>complete</ac:task-status><ac:task-body>Get a badge</ac:task-body></ac:task><ac:task><ac:task-id>2</ac:task-id><ac:task-status>incomplete</ac:task-status><ac:task-body>Meet the team</ac:task-body></ac:task></ac:task-list>' +
    '<ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">ENG-1</ac:parameter></ac:structured-macro>',
  onboarding:
    '<p>See the flow:</p><ac:image ac:alt="Flow"><ri:attachment ri:filename="diagram.png"/></ac:image>' +
    '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter><ac:plain-text-body><![CDATA[npm ci && npm test]]></ac:plain-text-body></ac:structured-macro>' +
    '<table><tbody><tr><th>Step</th><th>Owner</th></tr><tr><td>Laptop</td><td>Ada <ac:emoticon ac:name="smile" ac:emoji-fallback="🙂"/></td></tr></tbody></table>' +
    '<p>HR has the <ac:link><ri:page ri:space-key="HR" ri:content-title="Benefits"/><ac:plain-text-link-body><![CDATA[benefits]]></ac:plain-text-link-body></ac:link>.</p>',
  runbook:
    '<ac:structured-macro ac:name="expand"><ac:parameter ac:name="title">Restart</ac:parameter><ac:rich-text-body><p>Run <code>systemctl restart app</code>.</p></ac:rich-text-body></ac:structured-macro>',
  laptop: '<p>Back to <ac:link><ri:page ri:content-title="Onboarding"/></ac:link>.</p>',
};

function fakeConfluence(options: { nextLink?: string; dataCenter?: boolean; fileLocation?: string } = {}) {
  const calls: string[] = [];
  /** The Authorization header on each request to Atlassian's file host. */
  const fileHostAuth: Array<string | null> = [];
  const foreign: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}`);
    if (u.origin === 'https://api.media.atlassian.com') {
      fileHostAuth.push(new Headers(init?.headers).get('authorization'));
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    }
    if (u.origin !== SITE) foreign.push(u.origin);
    if (u.origin !== SITE) throw new Error(`unexpected origin ${u.origin}`);
    if (new Headers(init?.headers).get('authorization') !== AUTH) return json({ message: 'Unauthorized' }, 401);
    const p = u.pathname;
    if (p === '/wiki/api/v2/spaces') {
      return json({ results: u.searchParams.get('keys') === 'ENG' ? [{ id: '98306', key: 'ENG', name: 'Engineering', homepageId: '1001' }] : [] });
    }
    if (p === '/wiki/api/v2/spaces/98306/pages') {
      expect(u.searchParams.get('body-format')).toBe('storage');
      if (!u.searchParams.get('cursor')) {
        return json({
          results: [
            page('1001', 'Home', null, 0, STORAGE.home),
            page('1002', 'Onboarding', '1001', 2, STORAGE.onboarding),
            page('1003', 'Runbook', '1001', 1, STORAGE.runbook),
          ],
          _links: { next: options.nextLink ?? '/wiki/api/v2/spaces/98306/pages?cursor=abc&body-format=storage&status=current&limit=250' },
        });
      }
      return json({ results: [page('1004', 'Laptop setup', '1002', 0, STORAGE.laptop)], _links: {} });
    }
    const labels = p.match(/^\/wiki\/api\/v2\/pages\/(\d+)\/labels$/);
    if (labels) return json({ results: labels[1] === '1002' ? [{ id: 'l1', name: 'onboarding', prefix: 'global' }] : [] });
    const att = p.match(/^\/wiki\/api\/v2\/pages\/(\d+)\/attachments$/);
    if (att) {
      return json({
        results:
          att[1] === '1002'
            ? [
                { id: 'att1', title: 'diagram.png', mediaType: 'image/png', fileSize: PNG.length, downloadLink: '/download/attachments/1002/diagram.png?version=1&api=v2' },
                { id: 'att2', title: 'handbook.pdf', mediaType: 'application/pdf', fileSize: 1000, downloadLink: '/download/attachments/1002/handbook.pdf?version=1&api=v2' },
              ]
            : [],
      });
    }
    // Confluence Cloud: API tokens don't work on the browser link, only on the REST download, which redirects.
    if (p === '/wiki/download/attachments/1002/diagram.png') {
      return options.dataCenter ? new Response(PNG, { headers: { 'content-type': 'image/png' } }) : json({ message: 'Unauthorized' }, 401);
    }
    if (p === '/wiki/rest/api/content/1002/child/attachment/att1/download' && !options.dataCenter) {
      return new Response(null, { status: 302, headers: { location: options.fileLocation ?? 'https://api.media.atlassian.com/file/abc/binary?token=t' } });
    }
    if (p === '/wiki/api/v2/users-bulk' && init?.method === 'POST') {
      return json({ results: [{ accountId: 'u-ada', displayName: 'Ada Lovelace' }, { accountId: 'u-lin', displayName: 'Lin Wu' }] });
    }
    return json({ message: 'Not found' }, 404);
  };
  return { fetch, calls, fileHostAuth, foreign };
}

const base = { siteUrl: `${SITE}/wiki`, email: 'ada@example.com', token: 'atl-token', spaceKey: 'ENG' };

describe('Confluence Cloud by API token', () => {
  it('gets images through the REST download, without sending the token to the file host', async () => {
    const { fetch, calls, fileHostAuth } = fakeConfluence();
    const snapshot = await fetchConfluenceSpace({ ...base, fetch, sleep: async () => {} });
    expect(snapshot.build().some((f) => f.path.endsWith('diagram.png'))).toBe(true);
    expect(calls).not.toContain('GET /wiki/download/attachments/1002/diagram.png?version=1&api=v2');
    expect(fileHostAuth).toEqual([null]);
  });

  it('uses the page link where the REST download does not exist', async () => {
    const { fetch } = fakeConfluence({ dataCenter: true });
    const snapshot = await fetchConfluenceSpace({ ...base, fetch, sleep: async () => {} });
    expect(snapshot.build().some((f) => f.path.endsWith('diagram.png'))).toBe(true);
  });

  it.each(['https://evil.example.com/x', 'http://api.media.atlassian.com/x', 'https://169.254.169.254/latest', 'https://atlassian.com.evil.com/x'])(
    'leaves an image out when its download redirects to %s',
    async (fileLocation) => {
      const { fetch, foreign } = fakeConfluence({ fileLocation });
      const snapshot = await fetchConfluenceSpace({ ...base, fetch, sleep: async () => {} });
      expect(snapshot.build().some((f) => f.path.endsWith('diagram.png'))).toBe(false);
      expect(foreign).toEqual([]);
    },
  );

  it('fetches a space with its tree, links, images, labels and authors', async () => {
    const { fetch, calls } = fakeConfluence();
    const snapshot = await fetchConfluenceSpace({ ...base, fetch, sleep: async () => {} });
    expect(calls).not.toContain('GET /wiki/download/attachments/1002/handbook.pdf?version=1&api=v2');

    const exp = await readExport(new SourceTree(snapshot.build()));
    expect(exp).toMatchObject({ source: 'confluence', sourceLabel: 'Confluence space Engineering' });
    const plan = planImport(exp, { workspace: 'eng' });
    const byPath = Object.fromEntries(plan.pages.map((p) => [p.path, p]));
    expect(Object.keys(byPath).sort()).toEqual([
      'wiki/eng/home.md',
      'wiki/eng/home/onboarding.md',
      'wiki/eng/home/onboarding/laptop-setup.md',
      'wiki/eng/home/runbook.md',
    ]);
    const home = byPath['wiki/eng/home.md'];
    const runbook = byPath['wiki/eng/home/runbook.md'];
    const onboarding = byPath['wiki/eng/home/onboarding.md'];
    const laptop = byPath['wiki/eng/home/onboarding/laptop-setup.md'];
    // Confluence's own order among siblings comes along.
    expect(exp.pages.find((p) => p.title === 'Runbook')!.order).toBeLessThan(exp.pages.find((p) => p.title === 'Onboarding')!.order!);

    expect(home!.body).toContain('# Engineering');
    expect(home!.body).toContain('Start with [[wiki/eng/home/onboarding.md|onboarding]] and the [[wiki/eng/home/runbook.md|Runbook]].');
    expect(home!.body).toContain('[status](https://status.example.com)');
    expect(home!.body).toContain('> **Info**\n>\n> On call rotates weekly.');
    expect(home!.body).toContain('- [x] Get a badge\n- [ ] Meet the team');
    expect(home!).toMatchObject({ author: 'Ada Lovelace', createdAt: '2022-05-04T10:00:00.000Z', updatedAt: '2024-01-15T12:00:00.000Z' });
    expect(home!.properties).toMatchObject({ confluence_page_id: '1001', last_edited_by: 'Lin Wu' });

    expect(onboarding!.body).toContain('![Flow](distral-import:asset:');
    expect(onboarding!.body).toContain('```bash\nnpm ci && npm test\n```');
    expect(onboarding!.body).toContain('| Step | Owner |');
    expect(onboarding!.body).toContain('| Laptop | Ada 🙂 |');
    expect(onboarding!.body).toContain('HR has the benefits.');
    expect(onboarding!.body).toContain('## Attachments\n\nThese files stay in Confluence:\n\n- handbook.pdf');
    expect(onboarding!.tags).toEqual(expect.arrayContaining(['onboarding']));
    expect(runbook!.body).toContain('**Restart**\n\nRun `systemctl restart app`.');
    expect(laptop!.body).toContain('Back to [[wiki/eng/home/onboarding.md|Onboarding]].');
    expect(plan.assets.map((a) => a.filename)).toEqual(['diagram.png']);

    const messages = plan.report.issues.map((i) => i.message).join('\n');
    expect(messages).toContain('"jira" macro');
    expect(messages).not.toContain('toc');
  });

  it('only calls Confluence Cloud sites, and never follows a link to another host', async () => {
    expect(confluenceSiteOrigin('https://acme.atlassian.net/wiki/spaces/ENG')).toBe(SITE);
    for (const bad of ['http://acme.atlassian.net', 'https://example.com', 'https://169.254.169.254', 'https://user:pw@acme.atlassian.net', 'https://acme.atlassian.net.evil.com', 'not a url']) {
      expect(() => confluenceSiteOrigin(bad), bad).toThrow(/Confluence/);
    }
    expect(confluenceSiteOrigin('https://wiki.internal.example', ['wiki.internal.example'])).toBe('https://wiki.internal.example');

    const { fetch } = fakeConfluence({ nextLink: 'https://evil.example.com/wiki/api/v2/spaces/98306/pages?cursor=abc' });
    await expect(fetchConfluenceSpace({ ...base, fetch, sleep: async () => {} })).rejects.toThrow(/another site/);
    await expect(fetchConfluenceSpace({ ...base, token: 'nope', fetch: fakeConfluence().fetch, sleep: async () => {} })).rejects.toThrow(/didn't accept the token/);
    await expect(fetchConfluenceSpace({ ...base, spaceKey: 'NOPE', fetch: fakeConfluence().fetch })).rejects.toThrow(/no space with the key NOPE/);
  });
});
