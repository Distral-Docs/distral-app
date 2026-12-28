import type { AppNotification, MentionTarget } from '../api';

/**
 * Mention helpers for the comment box. Must match the server's handle rules in
 * apps/server/src/collaboration.ts: `@` then letters, digits, dot, underscore or hyphen, with an
 * optional `@domain` for full emails. An `@` right after a letter or digit (as in an email
 * written in prose) is not a mention.
 */
const HANDLE_CHARS = /[A-Za-z0-9._@-]/;

/** The mention being typed just before the caret, if any: where its `@` is and what follows. */
export function activeMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  let i = caret - 1;
  while (i >= 0 && HANDLE_CHARS.test(text[i]!) && text[i] !== '@') i -= 1;
  if (i < 0 || text[i] !== '@') return null;
  const before = i > 0 ? text[i - 1]! : '';
  if (before && /[A-Za-z0-9._%+-]/.test(before)) return null;
  const query = text.slice(i + 1, caret);
  if (query.length > 40 || /\s/.test(query)) return null;
  return { start: i, query };
}

/** People and agents matching what was typed, people first, best matches first. */
export function filterMentionTargets(targets: MentionTarget[], query: string, limit = 6): MentionTarget[] {
  const q = query.toLowerCase();
  const score = (t: MentionTarget) => {
    const handle = t.handle.toLowerCase();
    const name = t.name.toLowerCase();
    if (!q) return 3;
    if (handle.startsWith(q)) return 0;
    if (name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q))) return 1;
    if (handle.includes(q) || name.includes(q)) return 2;
    return -1;
  };
  return targets
    .map((t) => ({ t, s: score(t) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || (a.t.kind === b.t.kind ? a.t.name.localeCompare(b.t.name) : a.t.kind === 'person' ? -1 : 1))
    .slice(0, limit)
    .map((x) => x.t);
}

/** Replaces the typed `@query` with `@handle ` and returns the new text and caret. */
export function insertMention(text: string, start: number, caret: number, handle: string): { text: string; caret: number } {
  const inserted = `@${handle} `;
  return { text: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length };
}

/** Splits a comment body into plain text and known @mentions, for highlighting. */
export function splitMentions(body: string, handles: ReadonlySet<string>): Array<{ text: string; mention: boolean }> {
  const parts: Array<{ text: string; mention: boolean }> = [];
  const pattern = /(^|[^A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9._-]*(?:@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?)/g;
  let last = 0;
  for (const m of body.matchAll(pattern)) {
    const handle = m[2]!.replace(/[._-]+$/, '');
    if (!handles.has(handle.toLowerCase())) continue;
    const at = m.index! + m[1]!.length;
    if (at > last) parts.push({ text: body.slice(last, at), mention: false });
    parts.push({ text: `@${handle}`, mention: true });
    last = at + 1 + handle.length;
  }
  if (last < body.length) parts.push({ text: body.slice(last), mention: false });
  return parts;
}

/** What happened to a watched page, and the note the person wrote about it, if they wrote one. */
export function parsePageUpdate(excerpt: string): { verb: string; note: string } {
  const m = /^(created|edited|moved|deleted|restored)(?:: ([\s\S]*))?$/.exec(excerpt);
  if (!m) return { verb: 'changed', note: excerpt };
  const note = m[2] ?? '';
  // Without a note, saves are recorded under a line of their own ("Update wiki/eng/auth.md").
  return { verb: m[1]!, note: /^(Create|Update|Move|Delete|Restore|Rename) wiki\/\S/.test(note) ? '' : note };
}

/** One line saying what happened and where, e.g. "Bob Ito mentioned you on Refund limits". */
export function describeNotification(
  n: Pick<AppNotification, 'kind' | 'actor_name' | 'actor_type' | 'actor_client_name' | 'excerpt'>,
  title?: string | null,
): string {
  const on = title ? ` on ${title}` : '';
  const who = n.actor_type === 'agent' ? (n.actor_client_name ?? 'An agent') : n.actor_name;
  switch (n.kind) {
    case 'mention':
      return `${who} mentioned you${on}`;
    case 'reply':
      return `${who} replied in a thread you're in${on}`;
    case 'thread_resolved':
      return `${who} resolved your thread${on}`;
    case 'page_comment':
      return `${who} commented on ${title ?? 'a page you watch'}`;
    case 'page_updated':
      return `${who} ${parsePageUpdate(n.excerpt).verb} ${title ?? 'a page you watch'}`;
    case 'review_requested':
      return `${who} asked you to review a change${title ? ` to ${title}` : ''}`;
    case 'proposal_created':
      return `${who} suggested a change${title ? ` to ${title}` : ' to review'}`;
    case 'proposal_resolved':
      return `${who} reviewed a change${title ? ` to ${title}` : ''}`;
    case 'proposal_comment':
      return `${who} commented on a suggested change${title ? ` to ${title}` : ''}`;
    default:
      return who;
  }
}
