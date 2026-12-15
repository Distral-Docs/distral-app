import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { z } from 'zod';

/**
 * OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document,
 * MCP authorization 2025-11-25). A client uses an HTTPS URL as its client_id and the
 * authorization server fetches that URL to learn the client's name and redirect URIs.
 *
 * Fetching a URL supplied by an unknown client is a server-side request forgery
 * risk, so the fetch below only goes to public addresses: the address is checked
 * at connect time (inside the DNS lookup the socket actually uses), redirects are
 * not followed, and the body is capped.
 */

export const CLIENT_METADATA_MAX_BYTES = 5 * 1024;
const FETCH_TIMEOUT_MS = 5_000;
const CACHE_TTL_MS = 10 * 60 * 1000;

const ClientMetadataSchema = z.object({
  client_id: z.string().url(),
  client_name: z.string().min(1).max(120),
  redirect_uris: z.array(z.string().min(1)).min(1).max(20),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  client_uri: z.string().optional(),
  logo_uri: z.string().optional(),
});
export type ClientMetadata = z.infer<typeof ClientMetadataSchema>;

export type ClientMetadataFetcher = (url: string) => Promise<string>;

/** True when a client_id should be treated as a metadata document URL. */
export function isMetadataClientId(clientId: string): boolean {
  if (!clientId.startsWith('https://')) return false;
  try {
    const u = new URL(clientId);
    return u.protocol === 'https:' && u.pathname !== '/' && u.pathname !== '' && !u.username && !u.password && !u.hash;
  } catch {
    return false;
  }
}

/** Private, loopback, link-local, CGNAT, multicast and reserved ranges. */
export function isNonPublicAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number) as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isNonPublicAddress(mapped[1]!);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(lower) || lower.startsWith('64:ff9b:') || lower.startsWith('2001:db8');
  }
  return true;
}

const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => isNonPublicAddress(a.address));
    if (bad || list.length === 0) {
      return callback(new Error(`Refusing to fetch client metadata from non-public address ${bad?.address ?? ''}`), '', 0);
    }
    if ((options as dns.LookupOptions).all) {
      return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    }
    return callback(null, list[0]!.address, list[0]!.family);
  });
};

/** Default fetcher: HTTPS GET to a public address, no redirects, 5 KB cap, 5 s timeout. */
export const fetchClientMetadataDocument: ClientMetadataFetcher = (url) =>
  new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (net.isIP(parsed.hostname.replace(/^\[|\]$/g, '')) && isNonPublicAddress(parsed.hostname.replace(/^\[|\]$/g, ''))) {
      reject(new Error('Refusing to fetch client metadata from a non-public address'));
      return;
    }
    const req = https.get(
      url,
      { lookup: guardedLookup, timeout: FETCH_TIMEOUT_MS, headers: { accept: 'application/json' } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Client metadata fetch returned HTTP ${res.statusCode}`));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > CLIENT_METADATA_MAX_BYTES) {
            req.destroy(new Error('Client metadata document is too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Client metadata fetch timed out')));
    req.on('error', reject);
  });

/** Fetches, validates and caches client metadata documents. */
export class ClientMetadataResolver {
  private readonly cache = new Map<string, { doc: ClientMetadata; expiresAt: number }>();

  constructor(private readonly fetcher: ClientMetadataFetcher = fetchClientMetadataDocument) {}

  async resolve(clientId: string): Promise<ClientMetadata> {
    const cached = this.cache.get(clientId);
    if (cached && cached.expiresAt > Date.now()) return cached.doc;

    const body = await this.fetcher(clientId);
    if (Buffer.byteLength(body, 'utf8') > CLIENT_METADATA_MAX_BYTES) {
      throw new Error('Client metadata document is too large');
    }
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new Error('Client metadata document is not valid JSON');
    }
    const parsed = ClientMetadataSchema.safeParse(json);
    if (!parsed.success) {
      throw new Error('Client metadata document is missing client_id, client_name or redirect_uris');
    }
    if (parsed.data.client_id !== clientId) {
      throw new Error('Client metadata client_id does not match the URL it was fetched from');
    }
    // Metadata clients here are public clients. A document may name a preferred
    // method and a list of methods it supports (ChatGPT's does both); either is
    // fine as long as "none" is among them.
    const methods = [
      ...(parsed.data.token_endpoint_auth_method ? [parsed.data.token_endpoint_auth_method] : []),
      ...(parsed.data.token_endpoint_auth_methods_supported ?? []),
    ];
    if (methods.length > 0 && !methods.includes('none')) {
      throw new Error(`Metadata client must support token_endpoint_auth_method "none" (got ${methods.join(', ')})`);
    }
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(clientId, { doc: parsed.data, expiresAt: Date.now() + CACHE_TTL_MS });
    return parsed.data;
  }
}
