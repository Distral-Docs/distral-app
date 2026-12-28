import { describe, expect, it } from 'vitest';
import type { AuditRecord } from '../src/api';
import { describeAuditOutcome, describeModelUse, filterActivityEntries, writtenBy } from '../src/ui/activity-outcome';

function makeEntry(id: string, outcome: AuditRecord['outcome']): AuditRecord {
  return {
    id,
    timestamp: '2026-12-25T15:00:00.000Z',
    actor: 'agent',
    client: 'mcp',
    subject: 'reviewer@distral.app',
    operation: outcome === 'read' ? 'mcp:read_page' : 'update',
    workspace: 'default',
    pageIds: ['pg_1'],
    pagePaths: ['wiki/default/index.md'],
    sources: [],
    outcome,
    summary: `${outcome} event`,
  };
}

describe('activity outcome helpers', () => {
  it('maps every audit outcome to the expected badge metadata', () => {
    expect(describeAuditOutcome('committed')).toEqual({
      label: 'Committed',
      tone: 'green',
      icon: 'check',
    });
    expect(describeAuditOutcome('committed', true).label).toBe('Saved');
    expect(describeAuditOutcome('staged')).toEqual({
      label: 'Waiting for save',
      tone: 'neutral',
      icon: 'clock',
    });
    expect(describeAuditOutcome('conflict')).toEqual({
      label: 'Conflict',
      tone: 'amber',
      icon: 'alert',
    });
    expect(describeAuditOutcome('read')).toEqual({
      label: 'Read',
      tone: 'neutral',
      icon: 'eye',
    });
    expect(describeAuditOutcome('rejected')).toEqual({
      label: 'Rejected',
      tone: 'red',
      icon: 'x',
    });
  });

  it('filters out read receipts only when includeReads is false', () => {
    const entries = [
      makeEntry('1', 'committed'),
      makeEntry('2', 'read'),
      makeEntry('3', 'rejected'),
      makeEntry('4', 'conflict'),
      makeEntry('5', 'staged'),
    ];
    expect(filterActivityEntries(entries, { includeReads: false }).map((e) => e.id)).toEqual([
      '1',
      '3',
      '4',
      '5',
    ]);
    expect(filterActivityEntries(entries, { includeReads: true }).map((e) => e.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
  });
});

describe('which model touched a proposal', () => {
  it('says it in words', () => {
    const elsewhere = { mode: 'llm_assisted', provider: 'anthropic', model: 'm', data_flow_disclosure: 'client:drafted_with:anthropic/m' } as const;
    expect(writtenBy(elsewhere)).toBe('anthropic/m');
    expect(describeModelUse(elsewhere)).toBe('Written by anthropic/m.');
    const none = { mode: 'deterministic', provider: 'none', data_flow_disclosure: 'local:deterministic_no_llm' } as const;
    expect(writtenBy(none)).toBeNull();
    expect(describeModelUse(none)).toBe('Distral used no AI model.');
    expect(describeModelUse({ mode: 'llm_assisted', provider: 'ollama', model: 'm', data_flow_disclosure: 'local:ollama@http://127.0.0.1:11434 (m)' })).toBe('Merged with help from ollama/m.');
  });
});
