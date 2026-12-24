/** Event groups for the webhook form, in the order people think about them. */
export const WEBHOOK_EVENT_GROUPS: Array<{ label: string; events: Array<{ type: string; label: string }> }> = [
  {
    label: 'Pages',
    events: [
      { type: 'page.created', label: 'Created' },
      { type: 'page.updated', label: 'Edited' },
      { type: 'page.moved', label: 'Moved' },
      { type: 'page.deleted', label: 'Deleted' },
      { type: 'page.restored', label: 'Restored' },
      { type: 'page.verified', label: 'Verified' },
      { type: 'page.linked', label: 'Linked' },
    ],
  },
  {
    label: 'Comments',
    events: [
      { type: 'comment.created', label: 'New comments' },
      { type: 'comment.resolved', label: 'Resolved' },
    ],
  },
  {
    label: 'Proposed changes',
    events: [
      { type: 'proposal.created', label: 'Proposed' },
      { type: 'proposal.resolved', label: 'Approved or rejected' },
    ],
  },
];

/** A good starting set: what people usually want in a channel. */
export const DEFAULT_WEBHOOK_EVENTS = ['page.created', 'page.updated', 'comment.created', 'proposal.created', 'proposal.resolved'];

/** "Every workspace" or a comma-separated list, parsed into the API's form. */
export function parseWorkspaces(input: string): string[] {
  const list = input
    .split(',')
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  return list.length === 0 || list.includes('*') ? ['*'] : [...new Set(list)];
}

export function webhookStatusLine(h: {
  enabled: boolean;
  last_status: string | null;
  last_error: string | null;
  failures_in_a_row: number;
}): { text: string; tone: 'ok' | 'bad' | 'muted' } {
  if (!h.enabled) {
    return h.failures_in_a_row > 0
      ? { text: `Off after ${h.failures_in_a_row} failed deliveries in a row`, tone: 'bad' }
      : { text: 'Off', tone: 'muted' };
  }
  if (h.last_status === 'failed') return { text: `Last delivery failed: ${h.last_error ?? 'unknown error'}`, tone: 'bad' };
  if (h.last_status === 'sent') return { text: 'Last delivery worked', tone: 'ok' };
  return { text: 'Nothing sent yet', tone: 'muted' };
}

export function summarizeEvents(events: string[]): string {
  const all = WEBHOOK_EVENT_GROUPS.flatMap((g) => g.events.map((e) => e.type));
  if (all.every((e) => events.includes(e))) return 'All events';
  return WEBHOOK_EVENT_GROUPS.map((g) => {
    const picked = g.events.filter((e) => events.includes(e.type));
    if (picked.length === 0) return null;
    if (picked.length === g.events.length) return `${g.label}: all`;
    return `${g.label}: ${picked.map((e) => e.label.toLowerCase()).join(', ')}`;
  })
    .filter(Boolean)
    .join(' · ');
}
