/** Wire types and pure helpers for /api/live. Kept free of React so they can be tested in Node. */

export type PresenceState = 'viewing' | 'editing';

export interface PresenceMember {
  conn_id: string;
  user_key: string;
  name: string;
  kind: 'human' | 'agent';
  state: PresenceState;
  color: number;
  joined_at: string;
}

export interface PageChangedMessage {
  page_id: string;
  operation: string;
  revision: string;
  at: string;
  page_paths: string[];
  by: { name: string; user_key: string; kind: 'human' | 'agent'; color: number; via?: string };
  by_you: boolean;
}

/** One face per person: background and text, readable in light and dark themes. */
export const PRESENCE_PALETTE: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: '#5B33D1', fg: '#FFFFFF' },
  { bg: '#0F7B6C', fg: '#FFFFFF' },
  { bg: '#B4441A', fg: '#FFFFFF' },
  { bg: '#1D5FBF', fg: '#FFFFFF' },
  { bg: '#9A2D7A', fg: '#FFFFFF' },
  { bg: '#5F6B00', fg: '#FFFFFF' },
  { bg: '#A3123A', fg: '#FFFFFF' },
  { bg: '#3F4B5C', fg: '#FFFFFF' },
];

export function paletteFor(color: number): { bg: string; fg: string } {
  const i = Number.isInteger(color) ? Math.abs(color) % PRESENCE_PALETTE.length : 0;
  return PRESENCE_PALETTE[i]!;
}

export function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s._-]/gu, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0]}${words[words.length - 1]![0]}`.toUpperCase();
}

/**
 * The other people on a page: this connection left out, each person once (their editing tab wins
 * over a viewing one), editors first, then by when they arrived.
 */
export function othersOnPage(
  members: PresenceMember[],
  myConnId: string | null,
  myUserKey: string | null = null,
): PresenceMember[] {
  const byPerson = new Map<string, PresenceMember>();
  for (const m of members) {
    if (m.conn_id === myConnId) continue;
    if (myUserKey && m.user_key === myUserKey) continue;
    const seen = byPerson.get(m.user_key);
    if (!seen || (seen.state === 'viewing' && m.state === 'editing')) byPerson.set(m.user_key, m);
  }
  return [...byPerson.values()].sort((a, b) => {
    if (a.state !== b.state) return a.state === 'editing' ? -1 : 1;
    return a.joined_at.localeCompare(b.joined_at);
  });
}

/** "Ada Lovelace is editing", "Ada and Grace are here", "Ada and 3 others are here". */
export function presenceSummary(others: PresenceMember[]): string {
  if (others.length === 0) return '';
  const first = others[0]!.name;
  if (others.length === 1) return `${first} is ${others[0]!.state === 'editing' ? 'editing' : 'viewing'}`;
  if (others.length === 2) return `${first} and ${others[1]!.name} are here`;
  return `${first} and ${others.length - 1} others are here`;
}

function whoDidIt(msg: PageChangedMessage): string {
  if (msg.by_you) return 'You';
  return msg.by.via ? `${msg.by.name} (via ${msg.by.via})` : msg.by.name;
}

/** One sentence about a change someone else made to the page that's open. */
export function describePageChange(msg: PageChangedMessage): string {
  const who = whoDidIt(msg);
  const where = msg.by_you ? ' in another tab' : '';
  switch (msg.operation) {
    case 'delete':
      return `${who} moved this page to the trash${where}.`;
    case 'move':
      return `${who} moved this page${where}.`;
    case 'verify':
      return `${who} verified this page${where}.`;
    default:
      return `${who} saved a newer version of this page${where}.`;
  }
}

/** Whether a change should interrupt someone editing at `baseRevision`. */
export function changeAffectsEditor(
  msg: PageChangedMessage | null,
  baseRevision: string | null,
  savingNow: boolean,
): boolean {
  if (!msg) return false;
  if (msg.revision === baseRevision) return false;
  // Our own save lands while the request is still in flight; that isn't news.
  if (msg.by_you && savingNow) return false;
  return true;
}

/** The page's path after a change, when the change moved it. */
export function pathAfterChange(msg: PageChangedMessage, currentPath: string): string {
  if (msg.operation !== 'move') return currentPath;
  return msg.page_paths.find((p) => p !== currentPath) ?? currentPath;
}
