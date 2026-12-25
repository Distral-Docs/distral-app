import fs from 'node:fs';
import path from 'node:path';
import { Assistant } from '../lib/assistant.js';
import type { Person } from '../lib/person.js';
import type { Scenario } from '../lib/world.js';

const PAGE = 'wiki/product/guest-emails.md';

export const discussion: Scenario = {
  id: 'discussion',
  title: 'The team talks a page over',
  async run({ server, priya, tomas, maya, ken, lena, mintToken }, check) {
    const { token } = await mintToken('Release Bot', { subject: tomas.email });
    const bot = await Assistant.withToken(server.url, 'Release Bot', token);
    const inbox = async (who: Person) => (await who.must('GET', '/api/notifications?unread=1&limit=100')).notifications.filter((n: any) => n.page_path === PAGE);
    const say = (who: Person, body: Record<string, unknown>) => who.must('POST', '/api/comments', body);

    await priya.must('POST', '/api/page', { page_path: PAGE, title: 'Guest emails', content_markdown: '# Guest emails\n\n## Reminder\n\nSent the day before.\n\n## Thanks\n\nSent after the trip.\n' });
    await ken.must('PUT', '/api/watch', { page_path: PAGE, watching: true });

    const { comment } = await say(priya, { page_path: PAGE, section_heading: 'Reminder', body: 'Is a day enough, @tomas? @release-bot when did this ship? And @lena, what do captains say?' });
    check.that('Someone who is mentioned is told', (await inbox(tomas)).length === 1, await inbox(tomas));
    check.same('Someone who cannot read the page is not', await inbox(lena), []);
    check.same('Nobody is told about their own comment', await inbox(priya), []);
    check.same('Someone watching the page is told', (await inbox(ken)).length, 1);
    check.same('Someone else is left alone', await inbox(maya), []);

    const botInbox = await bot.must('list_notifications');
    check.that('A mentioned agent finds it in its own inbox', botInbox.notifications.some((n: any) => n.page_path === PAGE), botInbox);
    await bot.must('add_comment', { reply_to: comment.id, body: 'It shipped with release 41.' });
    await bot.must('mark_notifications_read', { all: true });
    check.same('It can clear its inbox', (await bot.must('list_notifications')).unread_count, 0);
    check.that('The person who asked is told about the answer', (await inbox(priya)).length === 1, await inbox(priya));

    await say(tomas, { parent_id: comment.id, body: 'Two days is better.' });
    const { comments } = await priya.must('GET', `/api/comments?path=${PAGE}`);
    check.same('The thread has both answers in order', comments[0].replies.map((r: any) => r.body), ['It shipped with release 41.', 'Two days is better.']);
    check.same('It shows which one an agent wrote', comments[0].replies.map((r: any) => r.author_type ?? r.actor_type), ['agent', 'human']);

    // A suggestion a person merges with one click.
    const suggestion = await bot.must('add_comment', { page_path: PAGE, section_heading: 'Reminder', body: 'Suggested wording', suggested_markdown: 'Sent two days before.' });
    const page = await priya.page(PAGE);
    const merge = await priya.call('POST', `/api/comments/${suggestion.comment.id}/resolve`, { action: 'merge', expected_revision: page.revision });
    check.same('A suggested text can be merged into the page', merge.status, 200);
    const text: string = (await priya.page(PAGE)).content_markdown;
    check.that('It lands in the section it was about', text.indexOf('Sent two days before.') > text.indexOf('## Reminder') && text.indexOf('Sent two days before.') < text.indexOf('## Thanks'), text);

    check.same('Resolving closes the thread', (await priya.call('POST', `/api/comments/${comment.id}/resolve`, { action: 'resolve' })).status, 200);
    await say(tomas, { parent_id: comment.id, body: 'One more thing.' });
    const reopened = (await priya.must('GET', `/api/comments/${comment.id}`)).thread;
    check.same('A new reply opens it again', reopened.status, 'open');
    check.that('Only the author can edit a comment', (await tomas.call('PATCH', `/api/comments/${comment.id}`, { body: 'Hacked' })).status >= 400);
    check.same('A viewer cannot comment', (await ken.call('POST', '/api/comments', { page_path: PAGE, body: 'Hi' })).status, 403);

    // Email, for people who asked for it.
    await maya.must('PUT', '/api/watch', { page_path: PAGE, watching: true });
    await say(priya, { page_path: PAGE, body: '@maya please read this <b>today</b>' });
    const sent = await maya.must('POST', '/api/notifications/test-email', {});
    const outbox = path.join(server.dataDir, 'outbox');
    const mail = fs.readdirSync(outbox).map((f) => fs.readFileSync(path.join(outbox, f), 'utf8')).find((m) => m.includes(maya.email));
    check.that('Maya gets an email about it, with a way to stop them', sent.sent !== undefined && mail && /List-Unsubscribe/i.test(mail), sent);
    await maya.must('POST', '/api/notifications/read', { all: true });
    check.same('Marking all read empties the count', (await maya.must('GET', '/api/notifications/unread-count')).unread_count, 0);
    await bot.close();
  },
};
