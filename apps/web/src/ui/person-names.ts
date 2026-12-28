import { useSyncExternalStore } from 'react';
import { api } from '../api';

/**
 * Pages and history record who did something by their sign-in, which is usually an email address.
 * This looks up the names people recognise, a batch at a time, and keeps them for the session.
 */
export class PersonNames {
  private names: ReadonlyMap<string, string> = new Map();
  private readonly asked = new Set<string>();
  private waiting: string[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly load: (ids: string[]) => Promise<Record<string, string>>) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes whenever a name arrives. */
  snapshot = (): ReadonlyMap<string, string> => this.names;

  /** The person's name, or the sign-in itself until it is known or when it belongs to nobody here. */
  nameOf = (id: string): string => {
    if (!this.asked.has(id)) {
      this.asked.add(id);
      if (this.waiting.push(id) === 1) setTimeout(() => void this.flush(), 0);
    }
    return this.names.get(id) ?? id;
  };

  private async flush(): Promise<void> {
    const ids = this.waiting;
    this.waiting = [];
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50);
      try {
        const found = await this.load(batch);
        this.names = new Map([...this.names, ...Object.entries(found)]);
        for (const listener of this.listeners) listener();
      } catch {
        // The sign-in stays on screen; the next thing that shows this person asks again.
        for (const id of batch) this.asked.delete(id);
      }
    }
  }
}

const store = new PersonNames(async (ids) => (await api.personNames(ids)).names);

/** Returns a lookup from a recorded sign-in to a person's name; the caller redraws when names arrive. */
export function usePersonNames(): (id: string) => string {
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return store.nameOf;
}
