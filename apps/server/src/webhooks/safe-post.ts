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

function expandIpv6Bytes(ip: string): Uint8Array | null {
  if (!net.isIPv6(ip)) return null;
  const clean = ip.toLowerCase().split('%')[0]!;
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (part.includes('.')) {
        if (i !== parts.length - 1 || !net.isIPv4(part)) return null;
        const octs = part.split('.').map(Number);
        out.push(((octs[0]! << 8) | octs[1]!) & 0xffff, ((octs[2]! << 8) | octs[3]!) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };
  const left = parseSide(halves[0]!);
  if (!left) return null;
  let groups: number[];
  if (halves.length === 2) {
    const right = parseSide(halves[1]!);
    if (!right || left.length + right.length >= 8) return null;
    groups = [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    bytes[i * 2] = (groups[i]! >>> 8) & 0xff;
    bytes[i * 2 + 1] = groups[i]! & 0xff;
  }
  return bytes;
}

function bytesAllZero(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) if (bytes[i] !== 0) return false;
  return true;
}

function extractEmbeddedIpv4(bytes: Uint8Array): string | null {
  const isV4Mapped = bytesAllZero(bytes, 0, 10) && bytes[10] === 0xff && bytes[11] === 0xff;
  const isV4Translated = bytesAllZero(bytes, 0, 8) && bytes[8] === 0xff && bytes[9] === 0xff && bytes[10] === 0 && bytes[11] === 0;
  const isNat64 =
    bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytesAllZero(bytes, 4, 12);
  const isV4Compatible =
    bytesAllZero(bytes, 0, 12) && !(bytesAllZero(bytes, 12, 15) && (bytes[15] === 0 || bytes[15] === 1));
  if (isV4Mapped || isV4Translated || isNat64 || isV4Compatible) {
    return `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
  }
  return null;
}

function isAwsIpv6Imds(bytes: Uint8Array): boolean {
  return (
    bytes[0] === 0xfd &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x0e &&
    bytes[3] === 0xc2 &&
    bytesAllZero(bytes, 4, 14) &&
    bytes[14] === 0x02 &&
    bytes[15] === 0x54
  );
}

/** True for cloud metadata and link-local addresses, blocked even when allowPrivate is on. */
export function isMetadataOrLinkLocal(address: string): boolean {
  if (net.isIPv4(address)) return inV4(address, '0.0.0.0/8') || inV4(address, '169.254.0.0/16');
  const bytes = expandIpv6Bytes(address);
  if (!bytes) return true;
  const embedded = extractEmbeddedIpv4(bytes);
  if (embedded) return isMetadataOrLinkLocal(embedded);
  if (bytesAllZero(bytes, 0, 16)) return true; // ::
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10
  return isAwsIpv6Imds(bytes);
}

/** True for addresses a webhook must not reach: private, loopback, link-local, reserved. */
export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) return BLOCKED_V4.some((c) => inV4(address, c));
  const bytes = expandIpv6Bytes(address);
  if (!bytes) return true;
  const embedded = extractEmbeddedIpv4(bytes);
  if (embedded) return isPrivateAddress(embedded);
  if (bytesAllZero(bytes, 0, 15) && (bytes[15] === 0 || bytes[15] === 1)) return true; // :: and ::1
  if ((bytes[0]! & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (bytes[0] === 0xff) return true; // multicast
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 2001:db8::/32
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytesAllZero(bytes, 2, 8)) return true; // 100::/64
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytesAllZero(bytes, 4, 12)) return true; // 64:ff9b::/96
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
  if (net.isIP(host) && isMetadataOrLinkLocal(host)) throw new WebhookUrlError('That address is a link-local or metadata address');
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
  for (const a of addresses) {
    if (isMetadataOrLinkLocal(a.address)) throw new WebhookUrlError(`${host} points to a link-local or metadata address`);
    if (!options.allowPrivate && isPrivateAddress(a.address)) throw new WebhookUrlError(`${host} points to a private network address`);
  }
  const target = addresses[0]!;
  const client = url.protocol === 'https:' ? https : http;
  const MAX_READ_BYTES = 65_536;
  return await new Promise<SafePostResult>((resolve, reject) => {
    let settled = false;
    const done = (result: SafePostResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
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
        let totalBytes = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          totalBytes += Buffer.byteLength(chunk, 'utf8');
          if (text.length < 2048) text += chunk;
          if (totalBytes > MAX_READ_BYTES) {
            done({ status: res.statusCode ?? 0, body: text.slice(0, 2048) });
            res.destroy();
          }
        });
        res.on('end', () => done({ status: res.statusCode ?? 0, body: text.slice(0, 2048) }));
        res.on('error', fail);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', fail);
    req.end(body);
  });
}
