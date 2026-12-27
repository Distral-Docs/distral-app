import dns from 'node:dns';
import net from 'node:net';
import { isPublicRoutableIp } from '@distral/shared';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * Outbound fencing for self-hosted servers. A service that connects to any address a stranger
 * types is an open proxy unless it is fenced in, so every request to a self-hosted Distral:
 * - goes to https on port 443 only;
 * - goes to a public address only: the host is resolved once per connection, every address it
 *   resolves to must be public, and the socket connects to the address that was checked (no
 *   second lookup an attacker could re-point);
 * - never follows redirects (callers pass redirect: 'manual' or 'error').
 * Distral Cloud is reached with the plain fetch; it is Distral's own.
 */

/** True for globally routable unicast addresses only (byte-level IPv4 + IPv6 + NAT64 check). */
export function isPublicAddress(ip: string): boolean {
  return isPublicRoutableIp(ip);
}

export class EgressError extends Error {}

/**
 * Drops trailing slashes in one pass. `s.replace(/\/+$/, '')` backtracks on long runs of slashes
 * that aren't at the end, and these strings come from requests.
 */
export function trimTrailingSlashes(input: string): string {
  let end = input.length;
  while (end > 0 && input[end - 1] === '/') end -= 1;
  return input.slice(0, end);
}

/**
 * Turns what a person typed ("docs.example.com", "https://docs.example.com/mcp") into the
 * server's origin. Refuses anything that isn't a plain https hostname on port 443.
 */
export function normalizeServerAddress(input: string, opts: { allowInsecure?: boolean } = {}): string {
  let raw = input.trim();
  if (!raw) throw new EgressError('Enter your Distral server’s address.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new EgressError('That doesn’t look like a web address.');
  }
  if (u.username || u.password) throw new EgressError('The address can’t include a user name or password.');
  if (opts.allowInsecure) return u.origin;
  if (u.protocol !== 'https:') throw new EgressError('Your server must use https.');
  if (u.port && u.port !== '443') throw new EgressError('Your server must be reachable on the standard https port (443).');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) throw new EgressError('Use your server’s domain name, not an IP address.');
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost') {
    throw new EgressError('Use your server’s public domain name.');
  }
  return u.origin;
}

/** True when `host` or one of its parent domains is on the blocklist. */
export function isBlockedHost(host: string, blocklist: readonly string[]): boolean {
  const h = host.toLowerCase();
  return blocklist.some((b) => h === b || h.endsWith(`.${b}`));
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** dns.lookup that fails unless every address the host resolves to is public. */
function guardedLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, '');
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => !isPublicAddress(a.address));
    if (list.length === 0 || bad) {
      const e = new EgressError(`${hostname} resolves to a private or reserved address`) as NodeJS.ErrnoException;
      e.code = 'EGRESS_REFUSED';
      return callback(e, '');
    }
    if (options.all) return callback(null, list);
    const first = list[0]!;
    callback(null, first.address, first.family);
  });
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * fetch for self-hosted servers. With allowInsecure (tests and local development only) it is
 * plain fetch: http, any port, private addresses.
 */
export function createGuardedFetch(opts: { allowInsecure?: boolean } = {}): FetchLike {
  if (opts.allowInsecure) return (url, init) => fetch(url, init);
  const agent = new Agent({ connect: { lookup: guardedLookup as never }, connections: 64 });
  return async (url, init) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || (u.port && u.port !== '443')) throw new EgressError('Only https on port 443 is allowed');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    // IP literals skip DNS, so check them here.
    if (net.isIP(host) && !isPublicAddress(host)) throw new EgressError(`${host} is a private or reserved address`);
    const res = await undiciFetch(url, { ...(init as object), dispatcher: agent } as never);
    return res as unknown as Response;
  };
}
