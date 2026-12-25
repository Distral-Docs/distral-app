import type { Scenario } from '../lib/world.js';

export const reorganise: Scenario = {
  id: 'reorganise',
  title: 'Priya tidies the wiki up',
  async run(world, check) {
    const { maya, priya, claude, claudeCode } = world;
    const create = (page_path: string, title: string, content_markdown: string, extra = {}) =>
      claude.call('create_page', { page_path, title, content_markdown, ...extra, ...claude.because('Write this page') });
    const from = 'wiki/product/payments.md';
    const to = 'wiki/engineering/payments/overview.md';

    const target = (await create(from, 'Payments', '# Payments\n\nStripe. See also [[product/payments#fees]].\n\n## Fees\n\n2.9%.')).body;
    await create('wiki/product/checkout.md', 'Checkout', 'Uses [[wiki/product/payments.md]], [[product/payments|Payments]] and [[wiki/product/payments|how we take money]].\n\n```\n[[wiki/product/payments.md]] in code stays\n```\n', {
      related: [from],
      relations: [{ rel: 'depends_on', to: from }],
    });
    await create('wiki/product/checkout-by-id.md', 'Checkout by id', 'Text.', { relations: [{ rel: 'depends_on', to: target.page_id }] });
    const pending = await claudeCode.must('propose_change', { operation: 'update', page_path: from, content_markdown: '# Payments\n\nStripe and PayPal. See also [[product/payments#fees]].\n\n## Fees\n\n2.9%.', ...claudeCode.because('Add PayPal') });
    const thread = await priya.must('POST', '/api/comments', { page_path: from, body: 'Is SEPA in?' });
    const share = await priya.must('POST', '/api/shares', { page_path: 'wiki/product/checkout.md' });

    const moved = await priya.call('POST', '/api/page/move', { page_path: from, new_path: to, title: 'How payments work', expected_revision: target.revision });
    check.same('A page can be moved to another workspace and renamed', moved.status, 200);
    const checkout = await priya.page('wiki/product/checkout.md');
    const links = [...checkout.content_markdown.matchAll(/\[\[([^\]|]+)/g)].map((m: RegExpMatchArray) => m[1]);
    check.same('Links in other pages follow it, and code is left alone', links.map((l) => l!.replace(/^wiki\//, '').replace(/\.md$/, '')), ['engineering/payments/overview', 'engineering/payments/overview', 'engineering/payments/overview', 'product/payments']);
    check.that('A link that used the old title gets the new one; a custom label stays', checkout.content_markdown.includes('|How payments work]]') && checkout.content_markdown.includes('|how we take money]]'), checkout.content_markdown);
    check.same('So do "related" and typed relations', [checkout.frontmatter.related, checkout.frontmatter.relations], [[to], [{ rel: 'depends_on', to }]]);
    check.that('Its comments follow', (await priya.must('GET', `/api/comments?path=${to}`)).comments.some((c: any) => c.id === thread.comment.id));
    check.that('A link to a heading in the page itself follows', (await priya.page(to)).content_markdown.includes('[[engineering/payments/overview#fees'), (await priya.page(to)).content_markdown);

    const approved = await priya.call('POST', `/api/proposals/${pending.id}/resolve`, { action: 'approve' });
    check.same('A suggestion made before the move can still be approved', approved.status, 200);
    const afterApproval = await priya.page(to);
    check.that('It changes the moved page and keeps the updated link', afterApproval.content_markdown.includes('PayPal') && afterApproval.content_markdown.includes('engineering/payments/overview#fees'), afterApproval.content_markdown);

    // The old address is free again.
    const reused = await create(from, 'Payments', 'What guests see when they pay.');
    check.that('A new page can take the old address', reused.ok, reused.body);

    // Deleted by mistake.
    const about = (await create('wiki/product/faq.md', 'FAQ', 'Questions captains ask.')).body;
    await create('wiki/product/help.md', 'Help', 'See [[wiki/product/faq]].');
    const faqShare = await priya.must('POST', '/api/shares', { page_path: 'wiki/product/faq.md' });
    const deleted = await claude.must('delete_page', { page_path: about.page_path, expected_revision: about.revision, ...claude.because('Maya asked to delete the FAQ') });
    check.same('Deleting says which pages still link here', deleted.linked_from, ['wiki/product/help.md']);
    check.that('A deleted page is gone from search', !(await claude.must('search_knowledge', { query: 'questions captains ask' })).hits.some((h: any) => h.page_path === about.page_path));
    check.that('It is in the trash', (await priya.must('GET', '/api/trash')).items.some((i: any) => i.trash_path === deleted.trash_path));
    await claude.must('restore_page', { trash_path: deleted.trash_path, ...claude.because('Bring the FAQ back') });
    const restored = await priya.page(about.page_path);
    check.that('It comes back as it was', restored.content_markdown.trim() === 'Questions captains ask.' && restored.page_id === about.page_id && !restored.frontmatter.deleted_at, restored);

    // Deleted, replaced by a new page, and then the old one is wanted after all.
    const gone = await claude.must('delete_page', { page_path: about.page_path, expected_revision: restored.revision, ...claude.because('Delete the FAQ again') });
    const replacement = await create(about.page_path, 'FAQ', 'Internal: our margins are 1.1%.');
    check.that('A new page can take a deleted page’s place', replacement.ok, replacement.body);
    const opened = await fetch(`${faqShare.url}/content`);
    check.same('A share link to the deleted page does not open the new page in its place', opened.status, 404);
    const beside = await claude.call('restore_page', { trash_path: gone.trash_path, restore_to: 'wiki/product/faq-old.md', ...claude.because('Bring the old FAQ back beside the new one') });
    check.that('The old page can be restored beside the new one', beside.ok, beside.body);

    check.same('A share link to a page that was not touched still opens', (await fetch(`${share.url}/content`)).status, 200);
    const missing = await priya.call('GET', '/api/page?path=wiki/product/never-existed.md');
    check.same('A page that never existed is "not found"', missing.status, 404);
    const history = await maya.must('GET', `/api/revisions?path=${to}`);
    check.that('A moved page keeps its history from before the move', history.revisions.length >= 3, history.revisions.length);
  },
};
