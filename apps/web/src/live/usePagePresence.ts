import { useCallback, useEffect, useRef, useState } from 'react';
import { withBase } from '../ui/base-path';
import { othersOnPage, type PageChangedMessage, type PresenceMember, type PresenceState } from './presence-logic';

/** Matches the server's 45s expiry with room to spare. */
const HEARTBEAT_MS = 20_000;

export interface PagePresence {
  /** Everyone else with this page open, one entry per person. */
  others: PresenceMember[];
  connected: boolean;
  /** The latest change someone committed to this page while it was open. */
  lastChange: PageChangedMessage | null;
  dismissChange(): void;
}

/**
 * Opens the page's live stream: who else is here, and word the moment the page is saved
 * (by a person or an agent). Pass `null` to stay offline, e.g. for a page not yet created.
 */
export function usePagePresence(pageId: string | null, state: PresenceState): PagePresence {
  const [members, setMembers] = useState<PresenceMember[]>([]);
  const [connected, setConnected] = useState(false);
  const [lastChange, setLastChange] = useState<PageChangedMessage | null>(null);
  const [generation, setGeneration] = useState(0);
  const connRef = useRef<{ connId: string; userKey: string } | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const beat = useCallback(
    async (nextState?: PresenceState) => {
      const conn = connRef.current;
      if (!pageId || !conn) return;
      try {
        const res = await fetch(withBase(`/api/live/pages/${encodeURIComponent(pageId)}/presence`), {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ conn_id: conn.connId, ...(nextState ? { state: nextState } : {}) }),
        });
        // The server forgot this connection (it restarted, or we slept): start over.
        if (res.status === 404) setGeneration((g) => g + 1);
      } catch {
        // Offline for a moment; EventSource reconnects on its own.
      }
    },
    [pageId],
  );

  useEffect(() => {
    if (!pageId || typeof EventSource === 'undefined') return;
    const url = withBase(
      `/api/live/pages/${encodeURIComponent(pageId)}/stream?state=${encodeURIComponent(stateRef.current)}`,
    );
    const source = new EventSource(url, { withCredentials: true });
    const parse = (e: MessageEvent) => {
      try {
        return JSON.parse(e.data as string);
      } catch {
        return null;
      }
    };
    source.addEventListener('hello', (e) => {
      const data = parse(e as MessageEvent);
      if (!data?.conn_id) return;
      connRef.current = { connId: data.conn_id, userKey: data.you?.user_key ?? '' };
      setConnected(true);
      // A reconnect opens with the state the page started with; restate the current one.
      if (data.you?.state !== stateRef.current) void beat(stateRef.current);
    });
    source.addEventListener('presence', (e) => {
      const data = parse(e as MessageEvent);
      if (Array.isArray(data?.members)) setMembers(data.members as PresenceMember[]);
    });
    source.addEventListener('page_changed', (e) => {
      const data = parse(e as MessageEvent);
      if (data?.revision) setLastChange(data as PageChangedMessage);
    });
    source.onerror = () => setConnected(false);
    const timer = window.setInterval(() => void beat(), HEARTBEAT_MS);
    return () => {
      window.clearInterval(timer);
      source.close();
      connRef.current = null;
      setConnected(false);
      setMembers([]);
    };
  }, [pageId, generation, beat]);

  // Switching between viewing and editing is heard at once.
  useEffect(() => {
    void beat(state);
  }, [state, beat]);

  useEffect(() => {
    setLastChange(null);
  }, [pageId]);

  const conn = connRef.current;
  return {
    others: othersOnPage(members, conn?.connId ?? null, conn?.userKey || null),
    connected,
    lastChange,
    dismissChange: useCallback(() => setLastChange(null), []),
  };
}
