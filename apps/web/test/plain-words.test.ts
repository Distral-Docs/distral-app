import { describe, expect, it } from 'vitest';
import { describeTask } from '../src/components/ContextDrawer';
import { describeIntegrity, describePolicy, plainWords } from '../src/ui/fact-words';
import { plainSummary } from '../src/ui/activity-outcome';
import { modeCopy } from '../src/ui/mode-copy';
import { usesTypedFields } from '../src/ui/ontology-logic';
import type { Ontology } from '../src/api';

describe('facts in plain words', () => {
  it('says what a rule means and never shows a bare id', () => {
    expect(describePolicy('pol_human_verified_guard')).toBe('A person verified this fact, so only a person can replace it');
    expect(describePolicy('pol_something_new')).toBe('Something new');
    expect(describeIntegrity('verified_hash')).toBe('checked against the original');
    expect(plainWords('deployment_event')).toBe('Deployment event');
  });
});

describe('open tasks beside a page', () => {
  const task = { title: 'Call the harbour', priority: 'medium', owner: null, tracker: 'linear', acceptance_criteria: null } as const;

  it('says nothing a checkbox doesn’t say', () => {
    expect(describeTask({ ...task, source: 'checkbox' })).toEqual([]);
  });

  it('keeps what a ticket table says', () => {
    expect(describeTask({ ...task, source: 'table', owner: 'Priya', priority: 'high' })).toEqual(['High', 'Priya', 'Linear']);
  });
});

describe('Simple mode', () => {
  const ontology = {
    version: 1,
    types: { note: {}, decision: { properties: { decided_on: { type: 'date' } } }, runbook: { required_sections: ['Steps'] } },
    relations: {},
  } as unknown as Ontology;
  const empty = { properties: {}, relations: [], issues: [] };

  it('shows page fields only when there is something to fill in or fix', () => {
    expect(usesTypedFields(ontology, 'note', empty)).toBe(false);
    expect(usesTypedFields(ontology, 'decision', empty)).toBe(true);
    expect(usesTypedFields(ontology, 'runbook', empty)).toBe(true);
    expect(usesTypedFields(ontology, 'note', { ...empty, relations: [{}] })).toBe(true);
    expect(usesTypedFields(null, 'note', empty)).toBe(false);
  });

  it('names the page instead of its file', () => {
    expect(plainSummary('Create wiki/product/boarding-my6.md (Boarding steps)')).toBe('Created Boarding steps');
    expect(plainSummary('Update wiki/product/prices.md')).toBe('Edited Prices');
    expect(plainSummary('Delete wiki/product/old-prices.md (moved to trash)')).toBe('Deleted Old Prices');
    expect(plainSummary('Move wiki/a/map.md to wiki/b/pier-map.md')).toBe('Moved Pier Map');
    expect(plainSummary('Rename wiki/a/map.md to "Pier map"')).toBe('Renamed a page to Pier map');
    expect(plainSummary('Update the pier numbers')).toBe('Update the pier numbers');
  });

  it('approves and saves instead of merging and committing', () => {
    const simple = modeCopy(false);
    expect(simple.approve).toBe('Approve');
    expect(simple.defaultDecision('Approved and committed')).toBe('');
    expect(simple.defaultDecision('Good catch')).toBe('Good catch');
  });

  it('calls the facts page the same thing in the sidebar and on the page', () => {
    for (const copy of [modeCopy(true), modeCopy(false)]) expect(copy.factsHeading).toBe(copy.factsNavLabel);
  });
});
