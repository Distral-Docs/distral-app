import { randomUUID } from 'node:crypto';

/** One email to one person. Bodies are UTF-8; the HTML part is optional. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Extra headers such as List-Unsubscribe. Values must be single-line. */
  headers?: Record<string, string>;
}

/** The address inside "Name <addr@example.com>", or the string itself. */
export function addressOf(mailbox: string): string {
  const m = mailbox.match(/<([^<>\s]+@[^<>\s]+)>\s*$/);
  return (m ? m[1]! : mailbox).replace(/[\r\n]+/g, '').trim();
}

const EMAIL_PATTERN = /^[^\s@<>()",;:\\[\]]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function isPlainAddress(addr: string): boolean {
  return EMAIL_PATTERN.test(addr) && addr.length <= 254;
}

/** Strips line breaks, so a header value can't start a new header. */
function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/** RFC 2047 encoded-words when the text isn't plain ASCII, each within the 75 characters the RFC allows. */
export function encodeHeaderText(text: string): string {
  const clean = headerValue(text);
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const words: string[] = [];
  let part = '';
  for (const char of clean) {
    if (Buffer.byteLength(part + char, 'utf8') > 45) {
      words.push(part);
      part = '';
    }
    part += char;
  }
  words.push(part);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** "Name <addr>" with the name encoded when needed. */
function encodeMailbox(mailbox: string): string {
  const addr = addressOf(mailbox);
  const m = mailbox.match(/^\s*"?([^"<]*?)"?\s*<[^<>]+>\s*$/);
  const name = m?.[1]?.trim();
  return name ? `${encodeHeaderText(name).includes('=?') ? encodeHeaderText(name) : `"${name.replace(/"/g, '')}"`} <${addr}>` : addr;
}

function base64Lines(text: string): string {
  return (
    Buffer.from(text, 'utf8')
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? ''
  );
}

/** Builds the full RFC 5322 message, with CRLF line endings. */
export function buildMime(from: string, msg: EmailMessage, now: Date = new Date()): string {
  const domain = addressOf(from).split('@')[1] ?? 'localhost';
  const headers: string[] = [
    `From: ${encodeMailbox(from)}`,
    `To: ${addressOf(msg.to)}`,
    `Subject: ${encodeHeaderText(msg.subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
  ];
  for (const [k, v] of Object.entries(msg.headers ?? {})) {
    if (/^[A-Za-z0-9-]+$/.test(k)) headers.push(`${k}: ${headerValue(v)}`);
  }
  const textPart = [
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(msg.text),
  ].join('\r\n');
  if (!msg.html) {
    return [...headers, textPart].join('\r\n') + '\r\n';
  }
  const boundary = `distral-${randomUUID()}`;
  return (
    [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      textPart,
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(msg.html),
      `--${boundary}--`,
    ].join('\r\n') + '\r\n'
  );
}
