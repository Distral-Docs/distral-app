import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Assistant } from '../lib/assistant.js';
import type { Scenario } from '../lib/world.js';

export const connect: Scenario = {
  id: 'connect',
  title: 'Everyone connects their assistant',
  async run({ server, maya, claude, chatgpt, claudeCode, mintToken }, check) {
    const tools = (await claude.client.listTools()).tools;
    const names = tools.map((t) => t.name);
    for (const tool of ['search_knowledge', 'read_page', 'create_page', 'capture_brainstorm', 'propose_change']) {
      check.that(`A chatbot that signed in is offered ${tool}`, names.includes(tool), names);
    }
    check.that('Every tool has a description and says whether it only reads', tools.every((t) => t.description && t.annotations?.readOnlyHint !== undefined));
    check.that('The assistant is told how to behave', (claude.client.getInstructions() ?? '').includes('expected_revision'));
    check.same('A token holder is offered the same tools', (await claudeCode.client.listTools()).tools.map((t) => t.name), names);

    // Each app acts for the person who connected it, and says which app it is.
    const saved = await chatgpt.must('create_page', {
      page_path: 'wiki/handbook/welcome.md',
      title: 'Welcome to Harborlight',
      content_markdown: 'We make a booking app for boat tours. Start with the first week guide.',
      ...chatgpt.because('Priya asked for a welcome page'),
    });
    const activity = await maya.must('GET', '/api/activity?path=wiki/handbook/welcome.md');
    check.that('The activity log names the person behind the app', activity.entries[0]?.user_name === 'Priya Nair', activity.entries[0]);
    check.that('A new page can be read straight away', (await claude.must('read_page', { page_path: saved.page_path })).revision === saved.revision);

    // Hours later the access token has run out and the app renews it.
    const { info, saved: tokens } = claude.settings!;
    const renew = (refreshToken: string) =>
      fetch(`${server.url}/oauth/token`, {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: info!.client_id }),
      });
    const renewed = await renew(tokens!.refresh_token!);
    const fresh = (await renewed.json()) as { access_token: string; refresh_token: string };
    check.same('An app can renew its access', renewed.status, 200);
    const again = await Assistant.withToken(server.url, 'Claude', fresh.access_token);
    check.that('Renewed access works', (await again.call('list_pages')).ok);
    await again.close();
    check.same('A refresh token that was already used is refused', (await renew(tokens!.refresh_token!)).status, 400);
    check.same('Reusing it ends the whole family, in case it was stolen', (await renew(fresh.refresh_token)).status, 400);

    const refused = async (token: string) =>
      new Client({ name: 'x', version: '1' })
        .connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
        .then(() => false, () => true);
    check.that('A made-up token is refused', await refused('dst_pat_000000000000000000000000000000000000000000000000'));
    const lost = await mintToken('Lost laptop');
    const laptop = await Assistant.withToken(server.url, 'Lost laptop', lost.token);
    check.that('A new token works', (await laptop.call('list_pages')).ok);
    await maya.must('DELETE', `/api/admin/tokens/${lost.id}`);
    check.that('A revoked token stops working at once', await laptop.call('list_pages').then((r) => !r.ok, () => true));
    await laptop.close();

    const reader = await Assistant.withToken(server.url, 'Voice reader', (await mintToken('Voice reader')).token, '?tools=reader');
    const readerTools = (await reader.client.listTools()).tools;
    check.that('A reader profile offers fewer tools, all of them reading', readerTools.length > 0 && readerTools.length < names.length && readerTools.every((t) => t.annotations?.readOnlyHint), readerTools.map((t) => t.name));
    await reader.close();
  },
};
