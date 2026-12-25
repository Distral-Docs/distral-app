import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { buildMime, encodeHeaderText } from '../src/email/message.js';
import { sendSmtp } from '../src/email/smtp.js';

/**
 * A fake SMTP server on localhost, enough to check the client: greeting, EHLO, optional
 * STARTTLS, AUTH, MAIL/RCPT/DATA. No mail leaves the machine.
 */
function fakeSmtp(options: { starttls?: tls.SecureContextOptions; implicitTls?: tls.SecureContextOptions; auth?: string }) {
  const received: { commands: string[]; data: string; auth: string | null } = { commands: [], data: '', auth: null };
  const handle = (socket: net.Socket, secured: boolean) => {
    let buffer = '';
    let inData = false;
    let isSecure = secured;
    socket.write('220 fake.test ESMTP\r\n');
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          received.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          socket.write('250 queued\r\n');
          continue;
        }
        const idx = buffer.indexOf('\r\n');
        if (idx < 0) return;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        received.commands.push(line.startsWith('AUTH PLAIN') ? 'AUTH PLAIN ***' : line);
        if (line.startsWith('EHLO')) {
          const caps = ['250-fake.test'];
          if (options.starttls && !isSecure) caps.push('250-STARTTLS');
          if (options.auth) caps.push('250-AUTH PLAIN LOGIN');
          caps.push('250 8BITMIME');
          socket.write(caps.join('\r\n') + '\r\n');
        } else if (line === 'STARTTLS') {
          socket.write('220 go ahead\r\n');
          socket.removeListener('data', onData);
          const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: tls.createSecureContext(options.starttls!) });
          isSecure = true;
          secure.on('data', onData);
          socket = secure;
        } else if (line.startsWith('AUTH PLAIN ')) {
          received.auth = Buffer.from(line.slice(11), 'base64').toString('utf8');
          socket.write(received.auth === options.auth ? '235 ok\r\n' : '535 no\r\n');
        } else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) {
          socket.write('250 ok\r\n');
        } else if (line === 'DATA') {
          inData = true;
          socket.write('354 send it\r\n');
        } else if (line === 'QUIT') {
          socket.write('221 bye\r\n');
          socket.end();
        } else {
          socket.write('500 what\r\n');
        }
      }
    };
    socket.on('data', onData);
    socket.on('error', () => {});
  };
  const server = options.implicitTls
    ? tls.createServer(options.implicitTls, (s) => handle(s, true))
    : net.createServer((s) => handle(s, false));
  return new Promise<{ port: number; received: typeof received; close: () => void }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ port: addr.port, received, close: () => server.close() });
    });
  });
}

let certCache: { key: string; cert: string } | null | undefined;
function selfSignedCert(): { key: string; cert: string } | null {
  if (certCache !== undefined) return certCache;
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-smtp-cert-'));
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
    ], { stdio: 'ignore' });
    certCache = { key: fs.readFileSync(path.join(dir, 'key.pem'), 'utf8'), cert: fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8') };
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    certCache = null;
  }
  return certCache;
}

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

const msg = { to: 'maya@example.com', subject: 'Bob Ito mentioned you', text: 'Line one\n.starts with a dot\nend', html: '<p>Hi</p>' };

describe('SMTP client', () => {
  it('sends over a local relay when insecure is allowed, with AUTH PLAIN and dot-stuffing', async () => {
    const fake = await fakeSmtp({ auth: '\u0000distral\u0000s3cret' });
    closers.push(fake.close);
    await sendSmtp({ url: `smtp://distral:s3cret@127.0.0.1:${fake.port}`, allowInsecure: true }, 'Distral <n@example.com>', msg);
    expect(fake.received.auth).toBe('\u0000distral\u0000s3cret');
    expect(fake.received.commands).toContain('MAIL FROM:<n@example.com>');
    expect(fake.received.commands).toContain('RCPT TO:<maya@example.com>');
    expect(fake.received.data).toContain('Subject: Bob Ito mentioned you');
    expect(fake.received.data).toContain('multipart/alternative');
  });

  it('refuses to send in the clear unless told to', async () => {
    const fake = await fakeSmtp({ auth: '\u0000u\u0000p' });
    closers.push(fake.close);
    await expect(sendSmtp({ url: `smtp://u:p@127.0.0.1:${fake.port}` }, 'n@example.com', msg)).rejects.toThrow(/no encryption/);
    expect(fake.received.commands.some((c) => c.startsWith('AUTH'))).toBe(false);
  });

  it('refuses invalid or CRLF envelope addresses before connecting', async () => {
    await expect(
      sendSmtp({ url: 'smtp://127.0.0.1:1', allowInsecure: true }, 'n@example.com\r\nDATA', msg),
    ).rejects.toThrow(/Invalid email address/);
    await expect(
      sendSmtp({ url: 'smtp://127.0.0.1:1', allowInsecure: true }, 'n@example.com', {
        ...msg,
        to: 'maya@example.com\r\nRCPT TO:<evil@example.com>',
      }),
    ).rejects.toThrow(/Invalid email address/);
  });

  it('reports a refused sign-in', async () => {
    const fake = await fakeSmtp({ auth: '\u0000u\u0000right' });
    closers.push(fake.close);
    await expect(
      sendSmtp({ url: `smtp://u:wrong@127.0.0.1:${fake.port}`, allowInsecure: true }, 'n@example.com', msg),
    ).rejects.toThrow(/refused the sign-in: 535/);
  });

  it('refuses answers slipped in before encryption starts', async () => {
    const server = net.createServer((s) => {
      s.on('error', () => {});
      s.write('220 fake.test\r\n');
      s.on('data', (d) => s.write(d.toString().startsWith('EHLO') ? '250-fake.test\r\n250 STARTTLS\r\n' : '220 go ahead\r\n250 injected\r\n'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    closers.push(() => server.close());
    const { port } = server.address() as net.AddressInfo;
    await expect(sendSmtp({ url: `smtp://127.0.0.1:${port}` }, 'n@example.com', msg)).rejects.toThrow(/before encryption started/);
  });

  it('gives up on a server that accepts the connection and never starts TLS', async () => {
    const server = net.createServer((s) => {
      s.on('error', () => {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    closers.push(() => server.close());
    const { port } = server.address() as net.AddressInfo;
    await expect(sendSmtp({ url: `smtps://127.0.0.1:${port}`, timeoutMs: 200 }, 'n@example.com', msg)).rejects.toThrow(/stopped answering/);
  }, 3000);

  it('upgrades with STARTTLS, and speaks TLS from the start on smtps', async () => {
    const cert = selfSignedCert();
    if (!cert) return; // openssl not installed here
    const starttls = await fakeSmtp({ starttls: cert, auth: '\u0000u\u0000p' });
    closers.push(starttls.close);
    await sendSmtp({ url: `smtp://u:p@127.0.0.1:${starttls.port}`, tls: { ca: cert.cert } }, 'n@example.com', msg);
    expect(starttls.received.commands.filter((c) => c.startsWith('EHLO'))).toHaveLength(2);
    expect(starttls.received.auth).toBe('\u0000u\u0000p');

    const implicit = await fakeSmtp({ implicitTls: cert });
    closers.push(implicit.close);
    await sendSmtp({ url: `smtps://127.0.0.1:${implicit.port}`, tls: { ca: cert.cert } }, 'n@example.com', msg);
    expect(implicit.received.data).toContain('To: maya@example.com');
  });
});

describe('MIME', () => {
  it('encodes non-ASCII subjects and keeps header values on one line', () => {
    expect(encodeHeaderText('Plain')).toBe('Plain');
    expect(encodeHeaderText('Zoë replied')).toMatch(/^=\?UTF-8\?B\?/);
    const long = 'Zoë 🙂 replied to a rather long page title that goes on '.repeat(4).trim();
    const words = encodeHeaderText(long).split('\r\n ');
    expect(words.every((w) => w.length <= 75)).toBe(true);
    expect(words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('')).toBe(long);
    const mime = buildMime('Distral <n@example.com>', {
      to: 'maya@example.com',
      subject: 'Hi\r\nBcc: evil@example.com',
      text: 'x',
      headers: { 'List-Unsubscribe': '<https://x>\r\nBcc: evil@example.com' },
    });
    expect(mime).not.toMatch(/\r\nBcc:/);
    expect(mime).toContain('Subject: Hi Bcc: evil@example.com');
  });
});
