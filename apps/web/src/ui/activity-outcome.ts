import type { AuditRecord } from '../api';

export type ActivityOutcomeTone = 'green' | 'neutral' | 'amber' | 'red';
export type ActivityOutcomeIcon = 'check' | 'clock' | 'alert' | 'x' | 'eye';

export interface ActivityOutcomeBadge {
  label: string;
  tone: ActivityOutcomeTone;
  icon: ActivityOutcomeIcon;
}

export function describeAuditOutcome(outcome: AuditRecord['outcome']): ActivityOutcomeBadge {
  switch (outcome) {
    case 'committed':
      return { label: 'Committed', tone: 'green', icon: 'check' };
    case 'staged':
      return { label: 'Waiting for save', tone: 'neutral', icon: 'clock' };
    case 'conflict':
      return { label: 'Conflict', tone: 'amber', icon: 'alert' };
    case 'read':
      return { label: 'Read', tone: 'neutral', icon: 'eye' };
    case 'rejected':
      return { label: 'Rejected', tone: 'red', icon: 'x' };
    default: {
      const _exhaustive: never = outcome;
      return { label: String(_exhaustive), tone: 'neutral', icon: 'clock' };
    }
  }
}

export function filterActivityEntries(
  entries: readonly AuditRecord[],
  options: { includeReads: boolean },
): AuditRecord[] {
  return options.includeReads ? [...entries] : entries.filter((e) => e.outcome !== 'read');
}
