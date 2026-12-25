import { Assistant } from '../lib/assistant.js';
import type { Scenario } from '../lib/world.js';

export const permissions: Scenario = {
  id: 'permissions',
  title: 'The contractor and the investor see only what they should',
  async run({ server, maya, lena, ken, mintToken, addPerson }, check) {
    const secret = 'wiki/engineering/incident-review.md';
    await maya.must('POST', '/api/page', { page_path: secret, title: 'Incident review', content_markdown: 'The outage was a kraken-shaped mistake. See [[wiki/sales/targets]].' });
    await maya.must('POST', '/api/page', { page_path: 'wiki/sales/targets.md', title: 'Targets', content_markdown: 'Forty captains by May.' });

    const lenasClaude = await Assistant.withSignIn(server.url, 'Claude', lena.email, 'https://claude.ai/api/mcp/auth_callback');
    const kensClaude = await Assistant.withSignIn(server.url, 'Claude', ken.email, 'https://claude.ai/api/mcp/auth_callback');
    const because = lenasClaude.because('Lena asked for this');

    const mentions = async (claim: string, ask: () => Promise<unknown>) => {
      const answer = JSON.stringify(await ask());
      check.that(claim, !/kraken|incident-review|Incident review/.test(answer), answer);
    };
    await mentions('Search shows Lena nothing from engineering', () => lenasClaude.call('search_knowledge', { query: 'kraken outage' }));
    await mentions('Neither does the page list', () => lenasClaude.call('list_pages'));
    await mentions('Neither does the graph', () => lena.call('GET', '/api/graph'));
    await mentions('Neither do backlinks', () => lenasClaude.call('read_page', { page_path: 'wiki/sales/targets.md' }));
    await mentions('Neither does the activity log', () => lena.call('GET', '/api/activity?limit=100'));
    await mentions('Neither does freshness', () => lenasClaude.call('list_freshness'));
    await mentions('Neither does a batch read', async () => {
      const res = await lenasClaude.call('read_page', { page_paths: [secret, 'wiki/sales/targets.md'] });
      return res.body.pages;
    });
    check.same('Opening the page is refused', (await lena.call('GET', `/api/page?path=${secret}`)).status, 403);
    check.same('So is commenting on it', (await lena.call('POST', '/api/comments', { page_path: secret, body: 'Hi' })).status, 403);

    const create = (args: Record<string, unknown>) => lenasClaude.call('create_page', { title: 'Lena', content_markdown: 'Text.', ...args, ...because });
    check.that('Lena can write where she works', (await create({ page_path: 'wiki/sales/hamburg-plan.md' })).ok);
    check.same('She cannot write in the handbook, which she only reads', (await create({ page_path: 'wiki/handbook/lena.md' })).code, 'WORKSPACE_FORBIDDEN');
    check.same('She cannot write in engineering', (await create({ page_path: 'wiki/engineering/lena.md' })).code, 'WORKSPACE_FORBIDDEN');
    // The folder decides, not the label on the request.
    const smuggled = await create({ page_path: 'wiki/engineering/lena.md', workspace: 'sales' });
    check.that('Calling it a "sales" page does not get it into the engineering folder', !smuggled.ok, smuggled.body);
    const suggested = await lenasClaude.call('propose_change', { operation: 'create', page_path: 'wiki/engineering/lena.md', workspace: 'sales', title: 'Lena', content_markdown: 'Text.', ...because });
    check.that('Neither does suggesting it', !suggested.ok, suggested.body);
    const captured = await lenasClaude.call('capture_brainstorm', { topic: 'Lena', summary: 'A long enough summary of something Lena wants to keep.', page_path: 'wiki/engineering/lena.md', workspace: 'sales', authorization_basis: because.authorization_basis });
    check.that('Neither does saving a chat there', !captured.ok, captured.body);
    const plan = await lena.page('wiki/sales/hamburg-plan.md');
    const pushed = await lena.call('POST', '/api/page/move', { page_path: plan.page_path, new_path: 'wiki/engineering/hamburg-plan.md', expected_revision: plan.revision });
    check.same('Neither does moving a page there', pushed.status, 403);

    check.that('Ken can read', (await kensClaude.call('read_page', { page_path: secret })).ok);
    for (const [what, tool, args] of [
      ['create a page', 'create_page', { page_path: 'wiki/sales/ken.md', title: 'Ken', content_markdown: 'x' }],
      ['suggest a change', 'propose_change', { operation: 'create', page_path: 'wiki/sales/ken.md', title: 'Ken', content_markdown: 'x' }],
      ['save a chat', 'capture_brainstorm', { topic: 'Ken', summary: 'A long enough summary of something Ken wants to keep.' }],
    ] as const) {
      const { actor, client, authorization_basis } = kensClaude.because('Ken asked for this');
      const res = await kensClaude.call(tool, { ...args, authorization_basis, ...(tool === 'capture_brainstorm' ? {} : { actor, client }) });
      check.same(`Ken's assistant cannot ${what}`, res.code, 'INSUFFICIENT_SCOPE');
    }
    check.same('Ken cannot see the people list', (await ken.call('GET', '/api/admin/users')).status, 403);
    check.same('Nor make himself a token', (await ken.call('POST', '/api/admin/tokens', { label: 'Mine' })).status, 403);

    // A token for one workspace.
    const salesOnly = await Assistant.withToken(server.url, 'CRM', (await mintToken('CRM', { workspaces: ['sales'] })).token);
    check.same('A token for sales cannot read engineering', (await salesOnly.call('read_page', { page_path: secret })).code, 'WORKSPACE_FORBIDDEN');
    check.that('It can read sales', (await salesOnly.call('read_page', { page_path: 'wiki/sales/targets.md' })).ok);

    // Someone leaves.
    const sam = await addPerson('sam', 'Sam Osei');
    const samsClaude = await Assistant.withSignIn(server.url, 'Claude', sam.email, 'https://claude.ai/api/mcp/auth_callback');
    check.that('Sam can work', (await samsClaude.call('list_pages')).ok);
    const account = (await maya.must('GET', '/api/admin/users')).users.find((u: any) => u.email === sam.email);
    await maya.must('PATCH', `/api/admin/users/${account.id}`, { status: 'deactivated' });
    check.same('When Sam leaves, the browser session ends', (await sam.call('GET', '/api/tree')).status, 401);
    check.that('And so does his assistant', await samsClaude.call('list_pages').then((r) => !r.ok, () => true));
    check.same('Nobody without an account sees anything', (await fetch(`${server.url}/api/tree`)).status, 401);
    await Promise.allSettled([lenasClaude.close(), kensClaude.close(), salesOnly.close(), samsClaude.close()]);
  },
};
