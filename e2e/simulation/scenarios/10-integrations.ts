import { HookReceiver } from '../lib/hook-receiver.js';
import { PNG } from '../lib/png.js';
import type { Scenario } from '../lib/world.js';

export const integrations: Scenario = {
  id: 'integrations',
  title: 'Webhooks, pictures and share links',
  async run({ server, hooks, maya, priya, claude, claudeCode }, check) {
    const { webhook, signing_secret } = await maya.must('POST', '/api/admin/webhooks', {
      name: 'Ops automation',
      kind: 'webhook',
      url: hooks.url,
      events: ['page.created', 'page.updated', 'proposal.created'],
      workspaces: ['product'],
    });
    const page = await claude.must('create_page', { page_path: 'wiki/product/launch.md', title: 'Launch', content_markdown: 'Launch is on 2 May.', ...claude.because('Write the launch date down') });
    await claude.must('create_page', { page_path: 'wiki/sales/private.md', title: 'Private', content_markdown: 'Not for the webhook.', ...claude.because('Write this down') });
    const created = await hooks.waitFor((h) => h.event.data?.page_path === page.page_path);
    check.that('The team’s automation hears about a new page', created);
    check.that('The message is signed with the secret Maya was given', created && HookReceiver.signatureHolds(created, signing_secret));
    await claudeCode.must('propose_change', { operation: 'update', page_path: page.page_path, content_markdown: 'Launch is on 9 May.', ...claudeCode.because('Suggest a later date') });
    check.that('It hears about suggestions', await hooks.waitFor((h) => h.event.type === 'proposal.created'));
    check.that('It hears nothing from workspaces it was not set up for', !hooks.received.some((h) => h.body.includes('private')));
    await maya.must('DELETE', `/api/admin/webhooks/${webhook.id}`);

    const form = new FormData();
    form.set('workspace', 'product');
    form.set('file', new File([PNG], 'logo.png', { type: 'image/png' }));
    const uploaded = (await (await priya.raw('POST', '/api/assets', form)).json()) as { url: string };
    const current = await priya.page(page.page_path);
    await priya.must('PUT', '/api/page', { page_path: page.page_path, expected_revision: current.revision, content_markdown: `${current.content_markdown}\n\n![Logo](${uploaded.url})\n` });
    const picture = await priya.raw('GET', uploaded.url);
    check.that('A picture on a page can be seen', picture.status === 200 && Buffer.from(await picture.arrayBuffer()).equals(PNG));
    check.same('But not by someone who is not signed in', (await fetch(`${server.url}${uploaded.url}`)).status, 401);
    const fake = new FormData();
    fake.set('workspace', 'product');
    fake.set('file', new File(['<script>alert(1)</script>'], 'evil.png', { type: 'image/png' }));
    check.same('A file that is not a picture is refused', (await priya.raw('POST', '/api/assets', fake)).status, 400);

    const { url, share } = await priya.must('POST', '/api/shares', { page_path: page.page_path, expires_in_days: 7 });
    const shared = await fetch(`${url}/content`);
    const body = await shared.text();
    check.that('Anyone with a share link can read the page', shared.status === 200 && body.includes('2 May'), body);
    const sharedPicture = /\/s\/[^")\s\\]+\/images\/[^")\s\\]+/.exec(body)?.[0];
    check.that('And see its picture', sharedPicture && (await fetch(`${server.url}${sharedPicture}`)).status === 200, body);
    check.that('But not who wrote it or where it is kept', !/priya@|wiki\/product/.test(body), body);
    await priya.must('POST', `/api/shares/${share.id}/revoke`);
    check.same('Once Priya takes it back, it opens nothing', (await fetch(`${url}/content`)).status, 404);
  },
};
