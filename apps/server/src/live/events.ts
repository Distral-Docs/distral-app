import { logger } from '../observability/logger.js';

/**
 * One Git commit that touched pages, as the rest of the server hears about it. Every write goes
 * through `commitFilesAtomic` (the web editor, MCP agents, proposals, imports), so this is the one
 * place that sees them all.
 */
export interface PageChangeEvent {
  /** Stable page ids from the commit's Distral-Page-Id trailers. A move keeps its id. */
  page_ids: string[];
  /** `create`, `update`, `move`, `delete`, `restore`, `verify`, ... */
  operation: string;
  /** Who the commit names as the actor (a person's subject or an agent's name). */
  actor: string;
  /** The client that wrote it, e.g. `distral-web-ui` or an MCP client's name. */
  client: string;
  /** The signed-in subject behind the write, when it differs from `actor`. */
  subject?: string;
  /** The new commit. */
  revision: string;
  changed_files: string[];
  summary: string;
  at: string;
}

export type PageChangeListener = (event: PageChangeEvent) => void;

/**
 * An in-process fan-out of page changes. Listeners run synchronously after the commit has landed;
 * one that throws is logged and the others still run, so a broken listener can never fail a save.
 */
export class PageEventBus {
  private readonly listeners = new Set<PageChangeListener>();

  subscribe(listener: PageChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: PageChangeEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (err) {
        logger.warn('page change listener failed', { err, operation: event.operation });
      }
    }
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}
