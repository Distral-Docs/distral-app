import { useCallback, useEffect, useRef, useState } from 'react';
import { LivePageConnection, type DraftInfo } from './connection';
import { othersOnPage, type PageChangedMessage, type PresenceMember, type PresenceState } from './presence-logic';

export interface PagePresence {
  /** Everyone else with this page open, one entry per person. */
  others: PresenceMember[];
  connected: boolean;
  /** The latest change someone committed to this page while it was open. */
  lastChange: PageChangedMessage | null;
  dismissChange(): void;
  /** The page's live connection; the editor attaches the live document to it. */
  connection: LivePageConnection | null;
  /** How this person appears to the others (name and colour). */
  self: PresenceMember | null;
  /** A shared draft waiting on this page, when the page was opened. */
  draft: DraftInfo | null;
}

/**
 * Opens the page's live stream: who else is here, and word the moment the page is saved
 * (by a person or an agent). Pass `null` to stay offline, e.g. for a page not yet created.
 * With `doc`, the same stream also carries the live document.
 */
export function usePagePresence(
  pageId: string | null,
  state: PresenceState,
  opts: { doc?: boolean; onCommentsChanged?: () => void } = {},
): PagePresence {
  const [members, setMembers] = useState<PresenceMember[]>([]);
  const [me, setMe] = useState<{ connId: string; userKey: string; member: PresenceMember | null } | null>(null);
  const [lastChange, setLastChange] = useState<PageChangedMessage | null>(null);
  const [connection, setConnection] = useState<LivePageConnection | null>(null);
  const [draft, setDraft] = useState<DraftInfo | null>(null);
  const withDoc = Boolean(opts.doc);
  const onCommentsChanged = useRef(opts.onCommentsChanged);
  onCommentsChanged.current = opts.onCommentsChanged;

  useEffect(() => {
    if (!pageId || typeof EventSource === 'undefined') return;
    const conn = new LivePageConnection(pageId, { state, doc: withDoc });
    let greeted = false;
    conn.on('hello', (hello) => {
      // Back after a dropped connection: comments may have come in meanwhile.
      if (greeted) onCommentsChanged.current?.();
      greeted = true;
      setMe({ connId: hello.conn_id, userKey: hello.you?.user_key ?? '', member: hello.you ?? null });
      setDraft(hello.draft ?? null);
    });
    // A save clears the draft.
    conn.on('page_changed', () => setDraft(null));
    conn.on('comments_changed', () => onCommentsChanged.current?.());
    conn.on('status', ({ connected }) => {
      if (!connected) setMe(null);
    });
    conn.on('presence', ({ members: next }) => {
      if (Array.isArray(next)) setMembers(next);
    });
    conn.on('page_changed', (change) => {
      if (change?.revision) setLastChange(change);
    });
    conn.open();
    setConnection(conn);
    return () => {
      conn.close();
      setConnection(null);
      setMembers([]);
      setMe(null);
      setLastChange(null);
      setDraft(null);
    };
    // The starting state only matters for the first hello; later changes go through setState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, withDoc]);

  // Switching between viewing and editing is heard at once.
  useEffect(() => {
    connection?.setState(state);
  }, [connection, state]);

  return {
    others: othersOnPage(members, me?.connId ?? null, me?.userKey || null),
    connected: me !== null,
    lastChange,
    dismissChange: useCallback(() => setLastChange(null), []),
    connection,
    self: me?.member ?? null,
    draft,
  };
}
