import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/**
 * Posts to a webhook URL without letting it reach this server's own network. The host is
 * resolved once, every address is checked, and the connection goes to the checked address (so a
 * name that changes its answer between the check and the connection can't slip through).
 * Redirects are not followed. Private, loopback and link-local addresses, and plain http, are
 * refused unless `allowPrivate` is on (for self-hosters whose receiver sits on their own network).
 */

export class WebhookUrlError extends Error {}

export interface SafePostOptions {
  allowPrivate: boolean;
  timeoutMs?: number;
  /** Replaces DNS, for tests. */
  resolve?: (host: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface SafePostResult {
  status: number;
  /** Up to 2 KB of the response body, for the delivery log. */
  body: string;
}

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

function inV4(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split('/') as [string, string];
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}

const BLOCKED_V4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
];

/** True for addresses a webhook must not reach: private, loopback, link-local, reserved. */
export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) return BLOCKED_V4.some((c) => inV4(address, c));
  if (!net.isIPv6(address)) return true;
  const a = address.toLowerCase();
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]!);
  if (a === '::' || a === '::1') return true;
  const first = Number.parseInt(a.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (a.startsWith('64:ff9b:') || a.startsWith('2001:db8:') || a.startsWith('100::')) return true;
  return false;
}

/** Checks a URL's form before it is saved. Throws WebhookUrlError with a reason a person can read. */
export function checkWebhookUrl(raw: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebhookUrlError('Not a valid URL');
  }
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
    throw new WebhookUrlError(allowPrivate ? 'The URL must start with https:// or http://' : 'The URL must start with https://');
  }
  if (url.username || url.password) throw new WebhookUrlError('Put credentials in the signing secret, not in the URL');
  if (url.port && !allowPrivate && url.port !== '443') throw new WebhookUrlError('Only the standard https port (443) is allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local'))) {
    throw new WebhookUrlError('That address is on a private network');
  }
  if (!allowPrivate && net.isIP(host) && isPrivateAddress(host)) throw new WebhookUrlError('That address is on a private network');
  return url;
}

export async function safePost(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  options: SafePostOptions,
): Promise<SafePostResult> {
  const url = checkWebhookUrl(rawUrl, options.allowPrivate);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host)
    ? [{ address: host, family: net.isIPv6(host) ? 6 : 4 }]
    : await (options.resolve ?? ((h) => dnsLookup(h, { all: true, verbatim: true })))(host);
  if (addresses.length === 0) throw new WebhookUrlError(`${host} has no address`);
  if (!options.allowPrivate) {
    for (const a of addresses) {
      if (isPrivateAddress(a.address)) throw new WebhookUrlError(`${host} points to a private network address`);
    }
  }
  const target = addresses[0]!;
  const client = url.protocol === 'https:' ? https : http;
  return await new Promise<SafePostResult>((resolve, reject) => {
    const req = client.request(
      {
        method: 'POST',
        protocol: url.protocol,
        hostname: host,
        port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        servername: net.isIP(host) ? undefined : host,
        // Connect to the address that was checked, not whatever the name resolves to next.
        lookup: ((_h: string, opts: { all?: boolean }, cb: (err: Error | null, ...rest: unknown[]) => void) => {
          if (opts?.all) cb(null, [{ address: target.address, family: target.family }]);
          else cb(null, target.address, target.family);
        }) as unknown as net.LookupFunction,
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
          'user-agent': 'Distral-Webhooks/1',
          ...headers,
        },
        timeout: options.timeoutMs ?? 10_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          if (text.length < 2048) text += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text.slice(0, 2048) }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(body);
  });
}
