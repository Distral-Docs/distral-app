/** What each rule that settles a fact means, for people who don't know its id. */
const POLICY_MEANINGS: Record<string, string> = {
  pol_ambiguous_entity_refusal: 'It wasn’t clear which topic this was about, so nothing was recorded',
  pol_authoritative_primary_verified: 'A first-hand source from someone trusted to report it confirmed this',
  pol_authoritative_promotion: 'A trusted, first-hand source confirmed an earlier suggestion',
  pol_authoritative_runtime_supersession: 'A newer first-hand source replaced the older answer',
  pol_authoritative_supersedes_proposed: 'A first-hand source replaced an unconfirmed suggestion',
  pol_conservative_dispute: 'Two answers disagree and neither is clearly right, so a person decides',
  pol_contextualize: 'Both answers hold, each in its own situation',
  pol_corroborate_keep_state: 'Another source agrees, but a person still has to confirm it',
  pol_default_proposed: 'New facts wait as suggestions until they are confirmed',
  pol_explicit_contradiction: 'A source says outright that this is wrong',
  pol_human_confirmation_verified: 'A person confirmed this',
  pol_human_lock_guard: 'A person locked this fact, so only a person can change it',
  pol_human_rejection: 'A person said this is wrong',
  pol_human_resolution: 'A person chose between the answers',
  pol_human_supersession: 'A person replaced the older answer',
  pol_human_verified_guard: 'A person verified this fact, so only a person can replace it',
  pol_stale_evidence_guard: 'Older evidence can’t replace a newer answer',
  pol_untrusted_operational_evidence: 'The source isn’t trusted to report this by itself, so a person checks it',
};

export function describePolicy(policyId: string): string {
  return POLICY_MEANINGS[policyId] ?? plainWords(policyId.replace(/^pol_/, ''));
}

const INTEGRITY: Record<string, string> = {
  verified_hash: 'checked against the original',
  signed: 'signed by its author',
  unverified: 'not checked against the original',
};

/** "deployment_event" reads as "Deployment event". */
export function plainWords(id: string): string {
  const words = id.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function describeIntegrity(status: string): string {
  return INTEGRITY[status] ?? plainWords(status).toLowerCase();
}
