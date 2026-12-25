import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ReceivedHook {
  headers: http.IncomingHttpHeaders;
  body: string;
  event: any;
}

/** The other end of an outgoing webhook, e.g. the team's own automation. */
export class HookReceiver {
  readonly received: ReceivedHook[] = [];
  /** Answers this many deliveries with an error first, like a service that is restarting. */
  failNext = 0;

  private constructor(
    readonly url: string,
    private readonly server: http.Server,
  ) {}

  static async start(): Promise<HookReceiver> {
    const server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const receiver = new HookReceiver(`http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, server);
    server.on('request', async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (receiver.failNext > 0) {
        receiver.failNext -= 1;
        res.writeHead(503).end();
        return;
      }
      receiver.received.push({ headers: req.headers, body, event: JSON.parse(body) });
      res.writeHead(204).end();
    });
    return receiver;
  }

  /** Checks a delivery's signature from the documented recipe, not with the server's own code. */
  static signatureHolds(hook: ReceivedHook, secret: string): boolean {
    const header = Object.entries(hook.headers).find(([name]) => name.endsWith('signature'))?.[1];
    const parts = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header));
    if (!parts) return false;
    const expected = createHmac('sha256', secret).update(`${parts[1]}.${hook.body}`).digest();
    return timingSafeEqual(expected, Buffer.from(parts[2]!, 'hex'));
  }

  async waitFor(match: (hook: ReceivedHook) => boolean, ms = 8000): Promise<ReceivedHook | null> {
    return eventually(async () => this.received.find(match) ?? null, ms);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

/** Asks again until there is an answer, for things Distral does in the background. */
export async function eventually<T>(ask: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T | null> {
  const until = Date.now() + ms;
  for (;;) {
    const answer = await ask();
    if (answer) return answer;
    if (Date.now() > until) return null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
