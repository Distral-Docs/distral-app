import type { Assistant } from '../lib/assistant.js';
import type { Scenario } from '../lib/world.js';

const WORKSPACE = 'engineering';
const API = { canonical_name: 'Booking API', entity_type: 'service', external_key: 'svc:booking-api' };

export const factsAndConflicts: Scenario = {
  id: 'facts',
  title: 'Assistants disagree about a fact and a person settles it',
  async run({ maya, tomas, claude, chatgpt, claudeCode }, check) {
    const page = await tomas.must('POST', '/api/page', { page_path: 'wiki/engineering/services/booking.md', title: 'Booking service', content_markdown: '# Booking service\n\nWritten by Tomás.\n' });
    const observe = (who: Assistant, predicate: string, value: unknown, extra: Record<string, unknown> = {}, claimExtra: Record<string, unknown> = {}) =>
      who.must('ingest_observation', {
        workspace: WORKSPACE,
        source_kind: 'ai_agent',
        claims: [{ entity: API, predicate, value, ...claimExtra }],
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Record what I learned' },
        ...extra,
      });
    const claims = async (predicate: string) =>
      (await claude.must('query_knowledge', { mode: 'current_claims', workspace: WORKSPACE, predicate })).claims as any[];

    const before = new Date().toISOString();
    const first = await observe(claude, 'owner', 'Tomás', { idempotency_key: 'chat-1' });
    const again = await observe(claude, 'owner', 'Tomás', { idempotency_key: 'chat-1' });
    check.that('Sending the same observation twice stores it once', again.deduplicated === true && first.observation?.id === again.observation?.id, { first, again });
    check.same('One claim about the owner exists', (await claims('owner')).map((c) => c.value), ['Tomás']);

    await observe(claudeCode, 'region', 'fra', {}, { scope: { env: 'production' } });
    await observe(claudeCode, 'region', 'ams', {}, { scope: { env: 'staging' } });
    const conflicts = async () => (await claude.must('reconcile_claims', { action: 'list_conflicts', workspace: WORKSPACE, status: 'open' })).conflicts as any[];
    check.same('Different values for staging and production do not conflict', await conflicts(), []);

    await observe(chatgpt, 'owner', 'Priya');
    const open = await conflicts();
    check.same('Two owners do', open.map((c) => c.conflict_kind), ['contradiction']);
    const values = (await claims('owner')).map((c) => c.value).sort();
    check.same('Neither value is thrown away', values, ['Priya', 'Tomás']);

    const priyasClaim = (await claims('owner')).find((c) => c.value === 'Priya');
    const byAgent = await claude.call('reconcile_claims', {
      action: 'propose_resolution',
      workspace: WORKSPACE,
      conflict_id: open[0].id,
      recommended_action: 'verify_claim',
      recommended_claim_id: priyasClaim.id,
      rationale: 'Priya took over in December.',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Suggest how to settle it' },
    });
    check.that('An assistant can suggest an answer, for a person to decide', byAgent.ok && byAgent.body.requires_human_review, byAgent.body);
    const settled = await maya.call('POST', `/api/reconciliation/conflicts/${open[0].id}/resolve`, { workspace: WORKSPACE, action: 'resolve', winning_claim_id: priyasClaim.id, resolution_summary: 'Priya owns it now.' });
    check.same('Maya settles it', settled.status, 200);
    const owners = await claims('owner');
    check.same('One owner is left, checked by a person', owners.map((c) => [c.value, c.state]), [['Priya', 'verified']]);

    await observe(chatgpt, 'owner', 'Ken');
    const still = (await claims('owner')).find((c) => c.value === 'Priya');
    check.that('An assistant cannot replace what a person settled', still && still.state !== 'superseded', await claims('owner'));

    const why = await claude.must('explain_claim', { workspace: WORKSPACE, claim_id: still.id });
    check.that('Distral can say why it believes it', JSON.stringify(why).includes('Priya owns it now.') || JSON.stringify(why).includes('maya'), why);
    const then = await claude.must('query_knowledge', { mode: 'historical_belief', workspace: WORKSPACE, as_of_recorded: before });
    check.same('Asked what it believed before all this, it says nothing', (then.claims ?? then.beliefs ?? []).length, 0);

    const raw = await claude.must('ingest_observation', { workspace: WORKSPACE, source_kind: 'mcp_client', raw_text: 'tomas said the api is on node 24 now', authorization_basis: { mode: 'user_directed', user_intent_summary: 'Note this down' } });
    check.that('Plain talk is kept and the assistant is asked to pull the facts out', JSON.stringify(raw).includes('extraction_required'), raw);

    // The settled facts appear on the service's page.
    const entity = (await claude.must('query_knowledge', { mode: 'entities', workspace: WORKSPACE, query: 'booking' })).entities[0];
    const linked = await maya.call('PUT', `/api/reconciliation/entities/${entity.id}/wiki-link`, { workspace: WORKSPACE, expected_version: entity.version, wiki_page_path: page.page_path });
    check.same('Maya connects the service to its page', linked.status, 200);
    const projected = await maya.call('POST', '/api/reconciliation/project', { workspace: WORKSPACE, entity_id: entity.id });
    check.same('The facts are written to it', projected.status, 200);
    const text: string = (await tomas.page(page.page_path)).content_markdown;
    check.that('Next to what Tomás wrote, which is untouched', text.includes('Written by Tomás.') && text.includes('Priya'), text);
    check.that('And search finds them there', (await claude.must('search_knowledge', { query: 'booking service owner Priya' })).hits.some((h: any) => h.page_path === page.page_path));
  },
};
