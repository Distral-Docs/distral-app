import dns from 'node:dns';
import net from 'node:net';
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

const blocked = new net.BlockList();
for (const [net4, bits] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including cloud metadata (169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  blocked.addSubnet(net4, bits, 'ipv4');
}
for (const [net6, bits] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments (Teredo, ORCHID, ...)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  blocked.addSubnet(net6, bits, 'ipv6');
}

/** IPv4 inside an IPv6 address that carries one (mapped, compatible or NAT64), else null. */
function embeddedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const m = /^(?:::ffff:(?:0:)?|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (m) return m[1]!;
  // Hex form, e.g. ::ffff:7f00:1 or 64:ff9b::7f00:1
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** True for globally routable unicast addresses only. */
export function isPublicAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family === 6) {
    const v4 = embeddedIpv4(ip);
    if (v4) return isPublicAddress(v4);
    return !blocked.check(ip, 'ipv6');
  }
  return false;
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
