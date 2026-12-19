/**
 * Keeps a long-lived MCP SSE stream (GET /mcp) from looking idle to proxies.
 *
 * Cloudflare, among others, drops a response that sends nothing for 100 seconds. A server with
 * nothing to say would lose every listening client that way, so this sends an SSE comment
 * (`: keepalive`) every 35 seconds. Clients ignore comment lines by the SSE spec.
 *
 * The timer stops, and `onClose` runs exactly once, when the client goes away (the request is
 * aborted or the body is cancelled) or when the server ends the stream itself.
 */
export const SSE_KEEPALIVE_INTERVAL_MS = 35_000;
export const SSE_KEEPALIVE_COMMENT = ': keepalive\n\n';

export function withSseKeepalive(
  res: Response,
  opts: { signal?: AbortSignal; intervalMs?: number; onClose?: () => void } = {},
): Response {
  const isEventStream = res.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream');
  if (!res.body || !isEventStream) {
    opts.onClose?.();
    return res;
  }
  const intervalMs = opts.intervalMs ?? SSE_KEEPALIVE_INTERVAL_MS;
  const comment = new TextEncoder().encode(SSE_KEEPALIVE_COMMENT);
  const upstream = res.body.getReader();
  let timer: ReturnType<typeof setInterval> | undefined;
  let finished = false;
  let onAbort: (() => void) | undefined;

  const finish = () => {
    if (finished) return;
    finished = true;
    if (timer !== undefined) clearInterval(timer);
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    upstream.cancel().catch(() => undefined);
    opts.onClose?.();
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const closeDownstream = () => {
        try {
          controller.close();
        } catch {
          // Already closed or errored.
        }
      };
      if (opts.signal?.aborted) {
        finish();
        closeDownstream();
        return;
      }
      onAbort = () => {
        finish();
        closeDownstream();
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      timer = setInterval(() => {
        try {
          controller.enqueue(comment);
        } catch {
          finish();
        }
      }, intervalMs);
      // Pass the server's own events through as they come.
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await upstream.read();
            if (done || finished) break;
            controller.enqueue(value);
          }
        } catch {
          // The server's stream failed: end ours too.
        } finally {
          if (!finished) {
            finish();
            closeDownstream();
          }
        }
      })();
    },
    cancel() {
      finish();
    },
  });

  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}
