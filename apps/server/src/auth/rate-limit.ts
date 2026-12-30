import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

/** Counts events per key in a sliding window; used to slow password guessing and registration floods. */
export class WindowCounter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}
  blocked(key: string): boolean {
    return this.recent(key).length >= this.limit;
  }
  add(key: string): void {
    const list = this.recent(key);
    list.push(Date.now());
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.hits.clear();
  }
  clear(key: string): void {
    this.hits.delete(key);
  }
  /** Seconds until the oldest counted event leaves the window. */
  retryAfterSeconds(key: string): number {
    const list = this.recent(key);
    if (list.length === 0) return 0;
    return Math.max(1, Math.ceil((list[0]! + this.windowMs - Date.now()) / 1000));
  }
  private recent(key: string): number[] {
    const cutoff = Date.now() - this.windowMs;
    return (this.hits.get(key) ?? []).filter((t) => t > cutoff);
  }
}

/**
 * One counter for every place a password or token is checked (OAuth sign-in
 * page and web login), so splitting guesses across them gains nothing.
 * 10 failures per address per 15 minutes.
 */
export function createFailedSignInCounter(): WindowCounter {
  return new WindowCounter(10, 15 * 60 * 1000);
}

export function clientIp(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
