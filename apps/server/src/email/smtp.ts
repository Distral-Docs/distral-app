import net from 'node:net';
import tls from 'node:tls';
import { addressOf, buildMime, isPlainAddress, type EmailMessage } from './message.js';

/**
 * A small SMTP client: one connection per message, TLS from the start (smtps://) or STARTTLS
 * (smtp://), AUTH PLAIN or LOGIN when the URL has a user. It refuses to send a password, or any
 * mail, over a connection that isn't encrypted unless `allowInsecure` is set for a local relay.
 */
export interface SmtpOptions {
  url: string;
  allowInsecure?: boolean;
  /** Name sent with EHLO. */
  clientName?: string;
  timeoutMs?: number;
  /** Extra TLS options (tests pass a CA). */
  tls?: tls.ConnectionOptions;
}

export class SmtpError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'SmtpError';
  }
}

interface Reply {
  code: number;
  lines: string[];
}

class Conversation {
  private buffer = '';
  private waiting: Array<{ resolve: (r: Reply) => void; reject: (e: Error) => void }> = [];
  private replies: Reply[] = [];
  private pending: string[] = [];
  private failure: Error | null = null;

  constructor(
    public socket: net.Socket,
    private readonly timeoutMs: number,
  ) {
    this.attach(socket);
  }

  attach(socket: net.Socket): void {
    this.socket = socket;
    socket.removeAllListeners('timeout');
    socket.setEncoding('utf8');
    socket.setTimeout(this.timeoutMs, () => this.fail(new SmtpError('The mail server stopped answering.')));
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('error', (err) => this.fail(err));
    socket.on('close', () => this.fail(new SmtpError('The mail server closed the connection.')));
  }

  /**
   * True when the server sent more than the replies read so far. Before TLS starts, that could be
   * someone on the network slipping in answers meant to be taken for encrypted ones.
   */
  hasUnread(): boolean {
    return this.buffer !== '' || this.pending.length > 0 || this.replies.length > 0;
  }

  /** Stops listening to the plain socket before it is wrapped in TLS. */
  detach(): void {
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('error');
    this.socket.removeAllListeners('close');
    // A late error on a socket nobody reads any more must not stop the process.
    this.socket.on('error', () => undefined);
    this.socket.setTimeout(0);
  }

  private fail(err: Error): void {
    if (this.failure) return;
    this.failure = err;
    for (const w of this.waiting.splice(0)) w.reject(err);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      const m = line.match(/^(\d{3})([ -])(.*)$/);
      if (!m) continue;
      this.pending.push(m[3]!);
      if (m[2] === ' ') {
        const reply = { code: Number(m[1]), lines: this.pending.splice(0) };
        const w = this.waiting.shift();
        if (w) w.resolve(reply);
        else this.replies.push(reply);
      }
    }
  }

  read(): Promise<Reply> {
    if (this.failure) return Promise.reject(this.failure);
    const ready = this.replies.shift();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  async command(line: string, expect: number[], what = line.split(' ')[0]!): Promise<Reply> {
    this.socket.write(`${line}\r\n`);
    const reply = await this.read();
    if (!expect.includes(reply.code)) {
      throw new SmtpError(`The mail server refused ${what}: ${reply.code} ${reply.lines.join(' ')}`.slice(0, 300), reply.code);
    }
    return reply;
  }
}

function connect(host: string, port: number, secure: boolean, timeoutMs: number, options: SmtpOptions): Promise<net.Socket> {
  const bare = host.replace(/^\[|\]$/g, '');
  const sni = net.isIP(bare) ? undefined : host;
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect(
          {
            host: bare,
            port,
            ...(sni ? { servername: sni } : { checkServerIdentity: (_name, cert) => tls.checkServerIdentity(bare, cert) }),
            ...options.tls,
          },
          () => resolve(socket),
        )
      : net.connect({ host: bare, port }, () => resolve(socket));
    failAfter(socket, timeoutMs);
    socket.once('error', reject);
  });
}

/** Until the conversation takes over the socket: a server that accepts and then says nothing must not hold up the queue. */
function failAfter(socket: net.Socket, timeoutMs: number): void {
  socket.setTimeout(timeoutMs, () => socket.destroy(new SmtpError('The mail server stopped answering.')));
}

function upgrade(socket: net.Socket, host: string, timeoutMs: number, options: SmtpOptions): Promise<tls.TLSSocket> {
  const bare = host.replace(/^\[|\]$/g, '');
  const sni = net.isIP(bare) ? undefined : host;
  return new Promise((resolve, reject) => {
    const secured = tls.connect(
      {
        socket,
        ...(sni ? { servername: sni } : { checkServerIdentity: (_name, cert) => tls.checkServerIdentity(bare, cert) }),
        ...options.tls,
      },
      () => resolve(secured),
    );
    failAfter(secured, timeoutMs);
    secured.once('error', reject);
  });
}

function capabilities(reply: Reply): Set<string> {
  return new Set(reply.lines.slice(1).map((l) => l.toUpperCase()));
}

/** Dot-stuffing: a line starting with "." gets another (RFC 5321 §4.5.2). */
function dotStuff(mime: string): string {
  return mime.replace(/(^|\r\n)\./g, '$1..');
}

export async function sendSmtp(options: SmtpOptions, from: string, msg: EmailMessage): Promise<void> {
  if (/[\r\n]/.test(from) || /[\r\n]/.test(msg.to)) {
    throw new SmtpError('Invalid email address');
  }
  const fromAddr = addressOf(from);
  const toAddr = addressOf(msg.to);
  if (!isPlainAddress(fromAddr) || !isPlainAddress(toAddr)) {
    throw new SmtpError('Invalid email address');
  }
  const url = new URL(options.url);
  const secure = url.protocol === 'smtps:';
  const host = url.hostname;
  const port = Number(url.port || (secure ? 465 : 587));
  const user = decodeURIComponent(url.username);
  const pass = decodeURIComponent(url.password);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const name = (options.clientName ?? 'distral').replace(/[^A-Za-z0-9.-]/g, '') || 'distral';

  const socket = await connect(host, port, secure, timeoutMs, options);
  const talk = new Conversation(socket, timeoutMs);
  try {
    const greeting = await talk.read();
    if (greeting.code !== 220) throw new SmtpError(`The mail server didn't greet: ${greeting.code}`, greeting.code);
    let caps = capabilities(await talk.command(`EHLO ${name}`, [250]));
    let encrypted = secure;
    if (!secure && caps.has('STARTTLS')) {
      await talk.command('STARTTLS', [220]);
      if (talk.hasUnread()) throw new SmtpError('The mail server sent data before encryption started.');
      talk.detach();
      const secured = await upgrade(talk.socket, host, timeoutMs, options);
      talk.attach(secured);
      encrypted = true;
      caps = capabilities(await talk.command(`EHLO ${name}`, [250]));
    }
    if (!encrypted && !options.allowInsecure) {
      throw new SmtpError('The mail server offers no encryption (STARTTLS). Set SMTP_ALLOW_INSECURE=true only for a local relay.');
    }
    if (user) {
      const auth = [...caps].find((c) => c.startsWith('AUTH')) ?? '';
      if (/\bPLAIN\b/.test(auth) || !/\bLOGIN\b/.test(auth)) {
        const token = Buffer.from(`\u0000${user}\u0000${pass}`, 'utf8').toString('base64');
        await talk.command(`AUTH PLAIN ${token}`, [235], 'the sign-in');
      } else {
        await talk.command('AUTH LOGIN', [334], 'the sign-in');
        await talk.command(Buffer.from(user, 'utf8').toString('base64'), [334], 'the sign-in');
        await talk.command(Buffer.from(pass, 'utf8').toString('base64'), [235], 'the sign-in');
      }
    }
    await talk.command(`MAIL FROM:<${fromAddr}>`, [250]);
    await talk.command(`RCPT TO:<${toAddr}>`, [250, 251]);
    await talk.command('DATA', [354]);
    talk.socket.write(dotStuff(buildMime(from, msg)));
    await talk.command('.', [250], 'the message');
    await talk.command('QUIT', [221]).catch(() => undefined);
  } finally {
    talk.detach();
    talk.socket.end();
    talk.socket.destroy();
  }
}
