import type { Scenario } from '../lib/world.js';

const PAGE = 'wiki/product/captain-app.md';
const LOCKED = '<!-- human:lock -->\nCaptains always have the last word.\n<!-- /human:lock -->';

export const workingTogether: Scenario = {
  id: 'together',
  title: 'People and agents edit the same page',
  async run({ maya, priya, tomas, claude, chatgpt, claudeCode }, check) {
    await priya.must('POST', '/api/page', {
      page_path: PAGE,
      title: 'Captain app',
      page_type: 'spec',
      content_markdown: `# Captain app\n\n${LOCKED}\n\n## Today\n\nShows today's trips.\n\n## Earnings\n\nShows this month's earnings.\n\n## Settings\n\nLanguage and boats.\n`,
    });

    // Two assistants read the same version; both write.
    const seen = await claude.must('read_page', { page_path: PAGE });
    const first = await claude.call('update_page', {
      page_path: PAGE,
      expected_revision: seen.revision,
      content_markdown: seen.content_markdown.replace("Shows today's trips.", "Shows today's trips, with the wind forecast."),
      ...claude.because('Add the forecast'),
    });
    check.that('The first write goes in', first.ok, first.body);
    const mine = seen.content_markdown.replace('Language and boats.', 'Language, boats and wind limit.');
    const stale = await chatgpt.call('update_page', { page_path: PAGE, expected_revision: seen.revision, content_markdown: mine, ...chatgpt.because('Add wind limit') });
    check.same('The second is told the page changed', stale.code, 'REVISION_CONFLICT');
    const merged = await chatgpt.must('reconcile_conflict', { page_path: PAGE, base_revision: seen.revision, incoming_markdown: mine });
    check.same('Edits to different sections merge cleanly', merged.status, 'clean_merge');
    const retry = await chatgpt.call('update_page', { page_path: PAGE, expected_revision: merged.current_revision, content_markdown: merged.proposed_markdown, ...chatgpt.because('Add wind limit') });
    check.that('The merged text can be saved', retry.ok, retry.body);
    const both = (await priya.page(PAGE)).content_markdown;
    check.that('Both changes are in the page', both.includes('wind forecast') && both.includes('wind limit'), both);

    // An agent may not touch what a person locked; a person may.
    const now = await claudeCode.must('read_page', { page_path: PAGE });
    const broken = await claudeCode.call('update_page', { page_path: PAGE, expected_revision: now.revision, content_markdown: now.content_markdown.replace('always', 'sometimes'), ...claudeCode.because('Soften the rule') });
    check.same('An agent cannot change locked text', broken.code, 'HUMAN_LOCK_VIOLATION');
    const deleted = await claudeCode.call('delete_page', { page_path: PAGE, expected_revision: now.revision, ...claudeCode.because('Clean up') });
    check.same('An agent cannot delete a page with locked text', deleted.code, 'HUMAN_LOCK_VIOLATION');
    const edited = await priya.edit(PAGE, (md) => md.replace('last word.', 'last word, always.'));
    check.that('Priya can change it herself', edited.revision);

    // Suggestions, reviewed by a person.
    const suggest = async (from: string, to: string) => {
      const page = await claudeCode.must('read_page', { page_path: PAGE });
      return claudeCode.must('propose_change', {
        operation: 'update',
        page_path: PAGE,
        expected_revision: page.revision,
        content_markdown: page.content_markdown.replace(from, to),
        reviewers: ['tomas'],
        ...claudeCode.because('Suggest a change'),
      });
    };
    const resolve = (id: string, action: string) => tomas.call('POST', `/api/proposals/${id}/resolve`, { action });
    const waiting = await suggest("this month's earnings", "this month's and last month's earnings");
    const inbox = await tomas.must('GET', '/api/notifications?unread=1');
    check.that('Tomás is told a review is waiting for him', inbox.notifications.some((n: any) => JSON.stringify(n).includes(waiting.id)), inbox.notifications);
    const flagged = await claude.must('read_page', { page_path: PAGE });
    check.same('Readers are told a change is pending', flagged.verification_status, 'pending_proposal');
    check.same('Approving commits it', (await resolve(waiting.id, 'approve')).status, 200);
    check.that('The page has the approved text', (await priya.page(PAGE)).content_markdown.includes("last month's earnings"));
    check.that('It cannot be approved twice', (await resolve(waiting.id, 'approve')).status >= 400);

    // Two suggestions for different sections, both good. Reviewing one must not strand the other.
    const a = await suggest("Shows today's trips", "Shows today's and tomorrow's trips");
    const b = await suggest('Language, boats', 'Language, time zone, boats');
    check.same('The first of two suggestions is approved', (await resolve(a.id, 'approve')).status, 200);
    const second = await resolve(b.id, 'approve');
    check.same('The second, about another section, can still be approved', second.status, 200);
    const final = (await priya.page(PAGE)).content_markdown;
    check.that('The page has both suggestions', final.includes("tomorrow's trips") && final.includes('time zone'), final);

    // Two suggestions for the same sentence: one has to lose, and nothing is overwritten silently.
    const c = await suggest('Language, time zone, boats and wind limit.', 'Everything about the boat.');
    const d = await suggest('Language, time zone, boats and wind limit.', 'Only the language.');
    await resolve(c.id, 'approve');
    check.same('A suggestion that contradicts an approved one is stopped', (await resolve(d.id, 'approve')).status, 409);
    check.that('The approved text stands', (await priya.page(PAGE)).content_markdown.includes('Everything about the boat.'));
    check.same('The other can be rejected', (await resolve(d.id, 'reject')).status, 200);

    // Checked by a person, then changed.
    await maya.must('POST', '/api/page/verify', { page_path: PAGE });
    check.same('A page Maya checked reads as verified', (await claude.must('read_page', { page_path: PAGE })).verification_status, 'verified');
    await claude.must('update_page', await (async () => {
      const page = await claude.must('read_page', { page_path: PAGE });
      return { page_path: PAGE, expected_revision: page.revision, content_markdown: `${page.content_markdown}\nNew line.\n`, ...claude.because('Add a line') };
    })());
    check.same('Once an agent edits it, it no longer does', (await claude.must('read_page', { page_path: PAGE })).verification_status, 'unverified');

    const { revisions } = await priya.must('GET', `/api/revisions?path=${PAGE}&limit=50`);
    check.that('The history lists every change', revisions.length >= 9, revisions.length);
    const detail = await priya.must('GET', `/api/revisions/${revisions[0].commitSha ?? revisions[0].commit_sha}`);
    check.that('A revision shows what changed', JSON.stringify(detail).includes('New line.'), detail);
  },
};
