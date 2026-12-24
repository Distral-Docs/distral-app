import type { ExtensionCallContext } from './contract.js';

/**
 * Calls Distral back with the short-lived token that came with a request.
 * The token acts as your extension with exactly the page permissions an admin
 * granted (pages:read, pages:propose, pages:write), so what works depends on
 * that grant. A new token comes with every request; don't keep one.
 */
export class DistralClient {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private nextId = 1;

  constructor(context: Pick<ExtensionCallContext, 'distral_url' | 'distral_token'>, options: { fetch?: typeof fetch } = {}) {
    if (!context.distral_token) {
      throw new Error(
        'This request carried no Distral token: ask the admin to grant pages:read, pages:propose or pages:write.',
      );
    }
    this.url = `${context.distral_url.replace(/\/$/, '')}/mcp`;
    this.token = context.distral_token;
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Calls a Distral MCP tool, such as search_knowledge or propose_change, and returns its parsed result. */
  async callTool<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/call', params: { name, arguments: args } }),
    });
    if (!res.ok) throw new DistralCallError(`Distral answered ${res.status}`, res.status);
    const message = parseRpc(await res.text());
    if (message.error) throw new DistralCallError(message.error.message ?? 'Distral refused the call', res.status);
    const result = message.result as { content?: Array<{ type: string; text?: string }>; isError?: boolean } | undefined;
    const text = result?.content?.find((c) => c.type === 'text')?.text ?? '';
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Plain text result.
    }
    if (result?.isError) {
      const code = (data as { code?: string })?.code;
      const msg = (data as { message?: string })?.message ?? text;
      throw new DistralCallError(msg, res.status, code);
    }
    return data as T;
  }

  /** Searches pages. Needs pages:read. */
  search(query: string, options: { workspace?: string; limit?: number } = {}) {
    return this.callTool('search_knowledge', { query, ...options });
  }

  /** Reads a page by path or id. Needs pages:read. */
  readPage(pagePath: string) {
    return this.callTool('read_page', { page_path: pagePath });
  }

  /** Suggests a change that waits for a person to approve it. Needs pages:propose or pages:write. */
  proposeChange(args: Record<string, unknown>) {
    return this.callTool('propose_change', args);
  }
}

export class DistralCallError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'DistralCallError';
  }
}

interface RpcMessage {
  result?: unknown;
  error?: { message?: string };
}

/** MCP over HTTP answers with JSON or with server-sent events; read either. */
function parseRpc(text: string): RpcMessage {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as RpcMessage;
  for (const line of trimmed.split('\n')) {
    if (line.startsWith('data:')) {
      const data = line.slice(5).trim();
      if (data.startsWith('{')) {
        const msg = JSON.parse(data) as RpcMessage;
        if ('result' in msg || 'error' in msg) return msg;
      }
    }
  }
  throw new DistralCallError('Distral answered in a shape the client does not understand', 200);
}
