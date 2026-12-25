import { describe, expect, it } from 'vitest';
import type { AuditRecord } from '../src/api';
import { describeAuditOutcome, filterActivityEntries } from '../src/ui/activity-outcome';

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
