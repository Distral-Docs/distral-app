import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  IngestionService,
  PolicyEngine,
  ReconciliationGovernanceService,
  ReconciliationPipeline,
  ReconciliationStore,
  openStateDb,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const human: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
  role: 'owner',
};
const agent: AuthPrincipal = {
  subject: 'agent@local',
  clientId: 'claude-desktop',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['eng'],
  writeWorkspaces: ['eng'],
  authType: 'pat',
  actorType: 'agent',
};
const basis = { mode: 'user_directed' as const, user_intent_summary: 'Record a fact' };

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-rec-human-'));
  const gitStore = new GitKnowledgeStore(path.join(dir, 'repo'));
  await gitStore.init();
  const db = openStateDb(path.join(dir, 'state.db'));
  const store = new ReconciliationStore({ db });
  store.init();
  const audit = new AuditStore(db);
  audit.init();
  const policy = new PolicyEngine(gitStore);
  const ingestion = new IngestionService({ store, policy, audit });
  const pipeline = new ReconciliationPipeline({ store, ingestion, policy, audit });
  const governance = new ReconciliationGovernanceService({ store, policy, audit });
  cleanups.push(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const submit = async (principal: AuthPrincipal, claim: Record<string, unknown>) => {
    const res = await pipeline.ingestAndReconcile(principal, {
      workspace: 'eng',
      source_kind: principal.actorType === 'human' ? 'human' : 'ai_agent',
      actor: 'any label',
      claims: [{ entity: { canonical_name: 'Billing', entity_type: 'service' }, ...claim }],
      authorization_basis: basis,
    });
    return res.claims[0]!;
  };
  return { store, governance, submit };
}

const confirmed = [{ evidence_kind: 'human_confirmation', excerpt: 'I confirm' }];
const deployment = [{ evidence_kind: 'deployment_event', origin_kind: 'primary', excerpt: 'Deployed' }];

describe('facts a person verified', () => {
  it('are not replaced by an agent that declares authoritative evidence, however often it tries', async () => {
    const { store, submit } = await setup();
    const fact = await submit(human, { predicate: 'runs_on', value: 'cloud-sql', evidence: confirmed });
    expect(fact.state).toBe('verified');

    const first = await submit(agent, { predicate: 'runs_on', value: 'sqlite', evidence: deployment });
    expect(first).toMatchObject({
      outcome: 'disputed',
      state: 'proposed',
      policy_id: 'pol_human_verified_guard',
      superseded_claim_ids: [],
    });
    expect(first.conflict_id).toBeTruthy();

    // Repeating the value takes the corroboration path; a third value meets the now-disputed fact.
    const again = await submit(agent, { predicate: 'runs_on', value: 'sqlite', evidence: deployment });
    expect(again).toMatchObject({ outcome: 'corroborated', policy_id: 'pol_human_verified_guard' });
    expect(again.state).not.toBe('verified');
    const other = await submit(agent, { predicate: 'runs_on', value: 'mysql', evidence: deployment });
    expect(other.superseded_claim_ids).toEqual([]);

    expect(store.getClaim('eng', fact.claim_id)!.state).toBe('disputed');

    // A person can still settle it.
    const settled = await submit(human, { predicate: 'runs_on', value: 'alloydb', evidence: confirmed });
    expect(settled.state).toBe('verified');
    expect(settled.superseded_claim_ids).toContain(fact.claim_id);
  });

  it('stay protected after a person verifies an agent claim, and after the conflict is dismissed', async () => {
    const { store, governance, submit } = await setup();
    const claim = await submit(agent, {
      predicate: 'runs_on',
      value: 'cloud-sql',
      evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Seen in config' }],
    });
    expect(store.isClaimHumanVerified('eng', claim.claim_id)).toBe(false);
    governance.verifyClaim(human, {
      workspace: 'eng',
      claimId: claim.claim_id,
      expectedVersion: store.getClaim('eng', claim.claim_id)!.version,
    });
    expect(store.isClaimHumanVerified('eng', claim.claim_id)).toBe(true);

    const rival = await submit(agent, { predicate: 'runs_on', value: 'sqlite', evidence: deployment });
    store.transitionConflictState({
      workspace: 'eng',
      conflictId: rival.conflict_id!,
      toState: 'dismissed',
      resolutionSummary: 'Wrong',
      actor: 'alice',
      subject: human.subject,
      client: 'web',
    });
    const retry = await submit(agent, { predicate: 'runs_on', value: 'sqlite', evidence: deployment });
    expect(retry.state).not.toBe('verified');
    expect(store.getClaim('eng', claim.claim_id)!.state).not.toBe('superseded');
  });

  it('keep their state when locked, even if an agent contradicts them', async () => {
    const { store, governance, submit } = await setup();
    const fact = await submit(human, { predicate: 'runs_on', value: 'cloud-sql', evidence: confirmed });
    governance.lockClaim(human, {
      workspace: 'eng',
      claimId: fact.claim_id,
      expectedVersion: store.getClaim('eng', fact.claim_id)!.version,
    });
    const res = await submit(agent, {
      predicate: 'runs_on',
      value: 'cloud-sql',
      stance: 'contradicts',
      evidence: [{ evidence_kind: 'agent_observation', excerpt: 'No' }],
    });
    expect(res.conflict_id).toBeTruthy();
    expect(store.getClaim('eng', fact.claim_id)!.state).toBe('verified');
  });
});

describe('agent-declared categories', () => {
  it("can't turn an ownership fact into operational state", async () => {
    const { store, submit } = await setup();
    const res = await submit(agent, {
      predicate: 'owner',
      predicate_category: 'runtime_state',
      value: 'team-a',
      evidence: deployment,
    });
    expect(res.state).toBe('proposed');
    expect(store.getClaim('eng', res.claim_id)!.predicate_category).toBe('ownership');
  });

  it('record the signed-in agent as verifier, not the label it sent', async () => {
    const { store, submit } = await setup();
    const res = await submit(agent, { predicate: 'runs_on', value: 'cloud-sql', evidence: deployment });
    expect(res.state).toBe('verified');
    expect(store.getClaim('eng', res.claim_id)!.verified_by).toBe('agent@local');

    // Among facts no person verified, operational evidence still moves the record forward.
    const next = await submit(agent, { predicate: 'runs_on', value: 'alloydb', evidence: deployment });
    expect(next.outcome).toBe('superseded_existing');
  });
});
