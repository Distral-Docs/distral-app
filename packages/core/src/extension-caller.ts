import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  DistralError,
  EXTENSION_API_VERSION,
  EXTENSION_HEADERS,
  EXTENSION_SIGNATURE_TOLERANCE_SECONDS,
} from '@distral/shared';

/**
 * Calls an extension's runtime: one signed HTTPS POST with a JSON body.
 *
 * Distral never runs extension code, but it does make requests to the URL an
 * admin approved. Those requests are kept narrow: no redirects, a timeout, a
 * cap on the response size, and an address check made on the very connection
 * (not on a separate lookup), so a name that resolves to a cloud metadata
 * address or, where the operator forbids it, a private network can't be used.
 */

export class ExtensionCallError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('EXTENSION_CALL_FAILED', message, 502, details);
  }
}

/** `t=<unix seconds>,v1=<hex>` over `<t>.<body>`, as EXTENSION_HEADERS.signature documents. */
export function signExtensionPayload(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

/**
 * Checks a signature header the way an extension should: constant-time, and
 * within the tolerance. Exported for extension authors and for tests.
 */
export function verifyExtensionSignature(
  secret: string,
  body: string,
  header: string | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  let t: number | null = null;
  const macs: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't' && /^\d{1,12}$/.test(value)) t = Number(value);
    if (key === 'v1' && /^[0-9a-f]{64}$/.test(value)) macs.push(value);
  }
  if (t === null || macs.length === 0) return false;
  if (Math.abs(nowSeconds - t) > EXTENSION_SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'));
  return macs.some((m) => {
    const got = Buffer.from(m);
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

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

/** Addresses no extension call may reach: cloud metadata services and other link-local ranges. */
function isLinkLocal(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 0 || (a === 169 && b === 254);
  }
  const bytes = expandIpv6Bytes(ip);
  if (!bytes) return true;
  const embedded = extractEmbeddedIpv4(bytes);
  if (embedded) return isLinkLocal(embedded);
  if (bytesAllZero(bytes, 0, 16)) return true; // ::
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10 link-local
  return isAwsIpv6Imds(bytes);
}

/** Loopback and private ranges. Allowed unless the operator blocks them. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number) as [number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }
  const bytes = expandIpv6Bytes(ip);
  if (!bytes) return true;
  const embedded = extractEmbeddedIpv4(bytes);
  if (embedded) return isPrivateAddress(embedded);
  if (bytesAllZero(bytes, 0, 15) && (bytes[15] === 0 || bytes[15] === 1)) return true; // :: and ::1
  if ((bytes[0]! & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (bytes[0] === 0xff) return true; // ff00::/8 multicast
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 2001:db8::/32
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytesAllZero(bytes, 2, 8)) return true; // 100::/64
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytesAllZero(bytes, 4, 12)) return true; // 64:ff9b::/96
  return false;
}

export interface ExtensionCallerOptions {
  /** Refuse loopback and private addresses too (set on shared hosting such as Distral Cloud). */
  blockPrivateNetwork?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Replaces DNS lookups (tests). */
  lookup?: typeof dns.lookup;
}

export interface ExtensionCallResult {
  status: number;
  body: unknown;
  request_id: string;
  duration_ms: number;
}

export class ExtensionCaller {
  private readonly blockPrivate: boolean;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly lookup: typeof dns.lookup;

  constructor(options: ExtensionCallerOptions = {}) {
    this.blockPrivate = options.blockPrivateNetwork ?? false;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxBytes = options.maxResponseBytes ?? 1024 * 1024;
    this.lookup = options.lookup ?? dns.lookup;
  }

  /** Is this address one we may connect to? */
  allowsAddress(ip: string, hostname: string): boolean {
    if (isLinkLocal(ip)) return false;
    if (!this.blockPrivate) return true;
    // While developing, http://localhost is allowed by the manifest rules; keep that working
    // only when private networks are allowed at all.
    void hostname;
    return !isPrivateAddress(ip);
  }

  /**
   * POSTs `payload` to `baseUrl + endpoint`, signed with `secret`.
   * Resolves with the parsed JSON body for 2xx answers; throws ExtensionCallError otherwise.
   */
  async post(params: {
    extensionId: string;
    baseUrl: string;
    endpoint: string;
    secret: string;
    payload: unknown;
    requestId?: string;
    /** Overrides the caller's limits for one call, such as an import that reads a large file. */
    timeoutMs?: number;
    maxResponseBytes?: number;
  }): Promise<ExtensionCallResult> {
    const timeoutMs = params.timeoutMs ?? this.timeoutMs;
    const maxBytes = params.maxResponseBytes ?? this.maxBytes;
    const base = new URL(params.baseUrl);
    const url = new URL(base.pathname.replace(/\/$/, '') + params.endpoint, base);
    if (url.origin !== base.origin) throw new ExtensionCallError('The endpoint leaves the extension\'s service');
    const requestId = params.requestId ?? `req_${randomUUID()}`;
    // Node skips the lookup for an address written as an IP, so check those here.
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(literal) && !this.allowsAddress(literal, literal)) {
      throw new ExtensionCallError(`${literal} is an address extensions may not reach`, { request_id: requestId });
    }
    const body = JSON.stringify(params.payload);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      'user-agent': 'Distral-Extensions/1',
      accept: 'application/json',
      [EXTENSION_HEADERS.signature]: signExtensionPayload(params.secret, body),
      [EXTENSION_HEADERS.extensionId]: params.extensionId,
      [EXTENSION_HEADERS.requestId]: requestId,
      [EXTENSION_HEADERS.apiVersion]: EXTENSION_API_VERSION,
    };
    return this.send({ url, method: 'POST', headers, body, requestId, timeoutMs, maxBytes });
  }

  /**
   * GETs JSON from `rawUrl` with the same network rules as calls to extensions (no link-local
   * addresses, no private ones when they are blocked, no redirects, a size limit). Used to read
   * extension directories and manifests published at a URL. Only https, or http on localhost.
   */
  async getJson(rawUrl: string, options: { maxResponseBytes?: number; timeoutMs?: number } = {}): Promise<ExtensionCallResult> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new ExtensionCallError('That is not a web address');
    }
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !localHttp) throw new ExtensionCallError('Use an https:// address');
    if (url.username || url.password) throw new ExtensionCallError('Addresses with a user name or password are not used');
    const requestId = `req_${randomUUID()}`;
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(literal) && !this.allowsAddress(literal, literal)) {
      throw new ExtensionCallError(`${literal} is an address extensions may not reach`, { request_id: requestId });
    }
    return this.send({
      url,
      method: 'GET',
      headers: { 'user-agent': 'Distral-Extensions/1', accept: 'application/json' },
      body: '',
      requestId,
      timeoutMs: options.timeoutMs ?? this.timeoutMs,
      maxBytes: options.maxResponseBytes ?? this.maxBytes,
    });
  }

  private send(params: {
    url: URL;
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body: string;
    requestId: string;
    timeoutMs: number;
    maxBytes: number;
  }): Promise<ExtensionCallResult> {
    const { url, headers, body, requestId, timeoutMs, maxBytes } = params;
    const started = Date.now();
    const lib = url.protocol === 'https:' ? https : http;
    const guardedLookup: typeof dns.lookup = ((hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
      this.lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err);
        const list = (Array.isArray(addresses) ? addresses : [{ address: addresses as unknown as string, family: 4 }]) as dns.LookupAddress[];
        const allowed = list.filter((a) => this.allowsAddress(a.address, hostname));
        if (allowed.length === 0) {
          return callback(Object.assign(new Error(`${hostname} resolves only to addresses extensions may not reach`), { code: 'EXT_BLOCKED' }));
        }
        if (options.all) return callback(null, allowed);
        return callback(null, allowed[0]!.address, allowed[0]!.family);
      });
    }) as typeof dns.lookup;

    return new Promise<ExtensionCallResult>((resolve, reject) => {
      const req = lib.request(
        url,
        { method: params.method, headers, lookup: guardedLookup, timeout: timeoutMs },
        (res) => {
          const status = res.statusCode ?? 0;
          const chunks: Buffer[] = [];
          let size = 0;
          let tooBig = false;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              if (!tooBig) {
                tooBig = true;
                reject(new ExtensionCallError(`The extension's answer is larger than ${Math.round(maxBytes / 1024)} KB`, { request_id: requestId }));
                res.destroy();
                req.destroy();
              }
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            if (tooBig) return;
            const duration = Date.now() - started;
            const text = Buffer.concat(chunks).toString('utf8');
            if (status >= 300 && status < 400) {
              return reject(new ExtensionCallError('The extension answered with a redirect, which Distral does not follow', { status, request_id: requestId }));
            }
            if (status < 200 || status >= 300) {
              return reject(
                new ExtensionCallError(`The extension answered ${status}`, {
                  status,
                  request_id: requestId,
                  body_preview: text.slice(0, 300),
                }),
              );
            }
            let parsed: unknown;
            try {
              parsed = text ? JSON.parse(text) : null;
            } catch {
              return reject(new ExtensionCallError('The extension\'s answer is not JSON', { status, request_id: requestId }));
            }
            resolve({ status, body: parsed, request_id: requestId, duration_ms: duration });
          });
          res.on('error', (err) => reject(err instanceof DistralError ? err : new ExtensionCallError(err.message, { request_id: requestId })));
        },
      );
      req.on('timeout', () => req.destroy(new ExtensionCallError(`The extension didn't answer within ${timeoutMs / 1000} s`, { request_id: requestId })));
      req.on('error', (err) => {
        if (err instanceof DistralError) return reject(err);
        const code = (err as NodeJS.ErrnoException).code;
        reject(
          new ExtensionCallError(
            code === 'EXT_BLOCKED' ? err.message : `Couldn't reach the extension: ${code ?? err.message}`,
            { request_id: requestId },
          ),
        );
      });
      req.end(body);
    });
  }
}

