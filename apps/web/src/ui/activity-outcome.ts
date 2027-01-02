import type { AuditRecord, ChangeProposal } from '../api';
import { formatPageSlug, formatSpaceName } from './platform';

export type ActivityOutcomeTone = 'green' | 'neutral' | 'amber' | 'red';
export type ActivityOutcomeIcon = 'check' | 'clock' | 'alert' | 'x' | 'eye';

export interface ActivityOutcomeBadge {
  label: string;
  tone: ActivityOutcomeTone;
  icon: ActivityOutcomeIcon;
}

export function describeAuditOutcome(outcome: AuditRecord['outcome'], simple = false): ActivityOutcomeBadge {
  switch (outcome) {
    case 'committed':
      return { label: simple ? 'Saved' : 'Committed', tone: 'green', icon: 'check' };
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

/** The model that wrote a proposal's text before it reached Distral, when the client said so. */
export function writtenBy(meta: ChangeProposal['provider_metadata']): string | null {
  const prefix = 'client:drafted_with:';
  return meta.data_flow_disclosure.startsWith(prefix) ? meta.data_flow_disclosure.slice(prefix.length) : null;
}

/** Says in words which model touched a proposal. The exact disclosure stays available beside it. */
export function describeModelUse(meta: ChangeProposal['provider_metadata']): string {
  const writer = writtenBy(meta);
  if (writer) return `Written by ${writer}.`;
  if (meta.mode === 'deterministic') return 'Distral used no AI model.';
  return `Merged with help from ${[meta.provider, meta.model].filter(Boolean).join('/') || 'an AI model'}.`;
}

const PAST: Record<string, string> = {
  Create: 'Created',
  Update: 'Edited',
  Move: 'Moved',
  Delete: 'Deleted',
  Restore: 'Restored',
};

/** What happened in plain words: "Created Boarding steps" for a change nobody left a note on, else the note. */
export function plainSummary(summary: string): string {
  const renamed = /^(?:Move (?:wiki|docs)\/\S+ to (?:wiki|docs)\/\S+ and rename|Rename (?:wiki|docs)\/\S+) to "(.+)"$/.exec(summary);
  if (renamed) return `Renamed a page to ${renamed[1]}`;
  const m = /^(Create|Update|Move|Delete|Restore) ((?:wiki|docs)\/\S+\.md)(?: to ((?:wiki|docs)\/\S+\.md))?(?: \((.+)\)| from the trash)?$/.exec(summary);
  if (!m) return summary;
  const title = m[1] === 'Create' && m[4] ? m[4] : formatSpaceName(formatPageSlug(m[3] ?? m[2]!));
  return `${PAST[m[1]!]} ${title}`;
}
