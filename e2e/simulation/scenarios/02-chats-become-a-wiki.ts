import { CHATS, FOLLOW_UP, THIN_CHAT } from '../material/chats.js';
import type { Scenario } from '../lib/world.js';

export const chatsBecomeAWiki: Scenario = {
  id: 'chats',
  title: 'Two weeks of messy chats become a wiki',
  async run({ claude, chatgpt, claudeCode, maya }, check) {
    const basis = (intent: string) => ({ authorization_basis: { mode: 'user_directed', user_intent_summary: intent } });
    const savedAt = new Map<string, string>();

    for (const chat of CHATS) {
      const assistant = chat.with === 'claude' ? claude : chatgpt;
      const res = await assistant.call('capture_brainstorm', { ...chat.capture, raw_transcript: chat.transcript, ...basis('Save what we decided') });
      if (!check.that(`The "${chat.id}" chat is saved`, res.ok && res.body.action_taken === 'created', res.body)) continue;
      const page = await assistant.must('read_page', { page_path: res.body.page_path });
      savedAt.set(chat.id, page.page_path);

      check.that(`"${chat.id}": the page is in the workspace that was named`, page.page_path.startsWith(`wiki/${chat.capture.workspace}/`) && page.frontmatter.workspace === chat.capture.workspace, page.frontmatter);
      const text: string = page.content_markdown;
      const facts = [
        chat.capture.topic,
        chat.capture.summary,
        ...(chat.capture.decisions ?? []).flatMap((d) => [d.decision, d.rationale]),
        ...(chat.capture.rejected_alternatives ?? []).flatMap((a) => [a.option, a.reason_rejected]),
        ...(chat.capture.specifics_and_numbers ?? []),
        ...(chat.capture.open_questions ?? []),
        ...(chat.capture.verbatim_excerpts ?? []),
      ];
      check.same(`"${chat.id}": nothing the assistant noted is lost`, facts.filter((f) => !text.includes(f)), []);
      check.that(`"${chat.id}": the raw chat is not in the page`, !text.includes(chat.transcript.split('\n')[0]!));
      const slug = page.page_path.split('/').pop()!.replace('.md', '');
      check.that(`"${chat.id}": the address says what the page is about`, !/untitled|^capture/.test(slug), page.page_path);
    }

    // The follow-ups come back out as they went in, even with a | in the title.
    const bookings = savedAt.get('double-booking');
    if (bookings) {
      const { actions } = await claudeCode.must('extract_actions', { page_path: bookings });
      const wanted = CHATS.find((c) => c.id === 'double-booking')!.capture.follow_up_tickets!;
      check.same('Follow-up tickets come back out with the same titles', actions.map((a: any) => a.title), wanted.map((t) => t.title));
      check.same('Their priorities, owners and trackers survive', actions.map((a: any) => [a.priority, a.owner, a.tracker]), wanted.map((t) => [t.priority, t.owner ?? null, t.tracker]));
    }

    const thin = await claude.call('capture_brainstorm', { ...THIN_CHAT, ...basis('Save this chat please') });
    check.that('A recap with nothing in it is sent back for more', !thin.ok && JSON.stringify(thin.body).includes('THIN_CAPTURE'), thin.body);

    // A later chat about something already written down goes to that page, as a suggestion.
    const later = await claude.must('capture_brainstorm', { ...FOLLOW_UP, ...basis('Add this to what we have on weather') });
    check.that('A follow-up chat finds the page it belongs to', later.page_path === savedAt.get('weather'), later);
    check.same('It waits for review instead of changing the page', later.action_taken, 'proposed');
    if (later.proposal_id) {
      const approved = await maya.call('POST', `/api/proposals/${later.proposal_id}/resolve`, { action: 'approve' });
      check.same('Maya can approve it', approved.status, 200);
      const page = await maya.page(later.page_path);
      check.that('The page keeps the old text and gains the new', page.content_markdown.includes('DWD open data') && page.content_markdown.includes('wind limit per boat'), page.content_markdown);
    }

    // Saving to a page by name, in a folder that isn't the default workspace.
    const named = await claude.must('capture_brainstorm', {
      topic: 'Refund policy',
      summary: 'Guests get all their money back up to 24 hours before departure, and half after that.',
      page_path: 'wiki/product/refund-policy.md',
      source_client: 'claude_mobile',
      ...basis('Save this as the refund policy page'),
    });
    const refund = await claude.must('read_page', { page_path: named.page_path });
    check.same('A chat saved to a named page belongs to the workspace of its folder', refund.frontmatter.workspace, 'product');

    // Weeks later, someone asks.
    for (const chat of CHATS) {
      const path = savedAt.get(chat.id);
      if (!path) continue;
      for (const { question, fact } of chat.askedLater) {
        const { hits } = await chatgpt.must('search_knowledge', { query: question, limit: 3 });
        const found = hits.some((h: any) => h.page_path === path);
        check.that(`Asking "${question}" finds the "${chat.id}" page in the first three`, found, hits.map((h: any) => h.page_path));
        if (!found) continue;
        const page = await chatgpt.must('read_page', { page_path: path, compact: true });
        check.that(`That page answers it ("${fact}")`, page.content_markdown.includes(fact));
      }
    }
  },
};
