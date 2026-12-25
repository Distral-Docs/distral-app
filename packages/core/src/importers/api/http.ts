/**
 * A small JSON client for the import APIs (Notion, Confluence): retries on rate
 * limits and server errors, honours Retry-After, caps response sizes, and never
 * follows a redirect, except a download's to a file host its caller names.
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class ImportApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ImportApiError';
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  headers: Record<string, string>;
  fetch?: FetchLike;
  /** Waits between retries; tests replace it. */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Name of the service in error messages. */
  service: string;
  maxRetries?: number;
  maxJsonBytes?: number;
}

const DEFAULT_MAX_JSON = 32 * 1024 * 1024;

export class ApiClient {
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly base: URL;
  requests = 0;

  constructor(private readonly options: ApiClientOptions) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.base = new URL(options.baseUrl);
  }

  /** Resolves a path or URL against the base, refusing any other host. */
  url(pathOrUrl: string): string {
    const url = new URL(pathOrUrl, this.base);
    if (url.origin !== this.base.origin) throw new ImportApiError(`${this.options.service} returned a link to another site.`);
    return url.toString();
  }

  async json<T>(pathOrUrl: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await this.request(this.url(pathOrUrl), {
      method: init.method ?? 'GET',
      headers: {
        ...this.options.headers,
        Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const bytes = await readCapped(res, this.options.maxJsonBytes ?? DEFAULT_MAX_JSON);
    if (!bytes) throw new ImportApiError(`${this.options.service} sent an answer that was too large.`);
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as T;
    } catch {
      throw new ImportApiError(`${this.options.service} sent an answer that wasn't JSON.`);
    }
  }

  /** Downloads a file; `undefined` when it is larger than `maxBytes`. */
  async download(url: string, maxBytes: number, options: { redirectHosts?: RegExp } = {}): Promise<Uint8Array | undefined> {
    // The token goes only to the service itself, never to a file host such as Notion's storage.
    const get = (from: string, redirects: boolean) =>
      this.request(from, { method: 'GET', headers: new URL(from).origin === this.base.origin ? this.options.headers : {} }, redirects);
    let res = await get(url, Boolean(options.redirectHosts));
    if (isRedirect(res)) {
      // One hop, over https, and only to a host the caller expects its files on.
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      const target = location && URL.canParse(location, url) ? new URL(location, url) : undefined;
      if (target?.protocol !== 'https:' || target.port || !options.redirectHosts?.test(target.hostname)) {
        throw new ImportApiError(describeStatus(this.options.service, res.status), res.status);
      }
      res = await get(target.toString(), false);
    }
    const length = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(length) && length > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    return readCapped(res, maxBytes);
  }

  private async request(url: string, init: RequestInit, allowRedirect = false): Promise<Response> {
    const max = this.options.maxRetries ?? 5;
    for (let attempt = 0; ; attempt += 1) {
      this.options.signal?.throwIfAborted();
      let res: Response;
      try {
        this.requests += 1;
        res = await this.fetchImpl(url, { ...init, redirect: 'manual', ...(this.options.signal ? { signal: this.options.signal } : {}) });
      } catch (err) {
        if (this.options.signal?.aborted) throw err;
        if (attempt >= max) throw new ImportApiError(`${this.options.service} could not be reached: ${err instanceof Error ? err.message : String(err)}`);
        await this.sleep(backoff(attempt));
        continue;
      }
      if (res.ok || (allowRedirect && isRedirect(res))) return res;
      if ((res.status === 429 || res.status >= 500) && attempt < max) {
        await res.body?.cancel().catch(() => undefined);
        await this.sleep(retryAfter(res.headers.get('retry-after')) ?? backoff(attempt));
        continue;
      }
      await res.body?.cancel().catch(() => undefined);
      throw new ImportApiError(describeStatus(this.options.service, res.status), res.status);
    }
  }
}

function isRedirect(res: Response): boolean {
  return res.status >= 300 && res.status < 400;
}

function backoff(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** attempt);
}

function retryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(60_000, Math.max(0, seconds * 1000));
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.min(60_000, Math.max(0, date - Date.now()));
}

function describeStatus(service: string, status: number): string {
  if (status === 401) return `${service} didn't accept the token. Check that it is current and copied whole.`;
  if (status === 403) return `${service} refused access. Check the token's permissions, and that the pages are shared with it.`;
  if (status === 404) return `${service} couldn't find what was asked for. Check the address and the space or page.`;
  if (status >= 300 && status < 400) return `${service} answered with a redirect, which the importer doesn't follow.`;
  return `${service} answered with an error (HTTP ${status}).`;
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array | undefined> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
