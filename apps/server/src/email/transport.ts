import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ServerConfig } from '../config.js';
import { logger } from '../observability/logger.js';
import { buildMime, isPlainAddress, addressOf, type EmailMessage } from './message.js';
import { sendSmtp } from './smtp.js';

/** Where notification emails go. Chosen by EMAIL_TRANSPORT. */
export interface EmailTransport {
  readonly kind: 'none' | 'log' | 'file' | 'smtp' | 'memory';
  /** True when messages actually leave the process (log and file count, for development). */
  readonly enabled: boolean;
  send(msg: EmailMessage): Promise<void>;
}

/** Keeps messages in memory; for tests. */
export class MemoryTransport implements EmailTransport {
  readonly kind = 'memory' as const;
  readonly enabled = true;
  readonly sent: EmailMessage[] = [];
  async send(msg: EmailMessage): Promise<void> {
    this.sent.push(msg);
  }
}

export function createEmailTransport(config: ServerConfig['email']): EmailTransport {
  const check = (msg: EmailMessage) => {
    if (!isPlainAddress(addressOf(msg.to))) throw new Error(`Not an email address: ${msg.to}`);
  };
  switch (config.transport) {
    case 'log':
      return {
        kind: 'log',
        enabled: true,
        async send(msg) {
          check(msg);
          logger.info('email (EMAIL_TRANSPORT=log, not sent)', { to: msg.to, subject: msg.subject, text: msg.text });
        },
      };
    case 'file':
      return {
        kind: 'file',
        enabled: true,
        async send(msg) {
          check(msg);
          await fs.mkdir(config.fileDir, { recursive: true });
          const file = path.join(config.fileDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.eml`);
          await fs.writeFile(file, buildMime(config.from, msg), { mode: 0o600 });
        },
      };
    case 'smtp':
      return {
        kind: 'smtp',
        enabled: true,
        async send(msg) {
          check(msg);
          await sendSmtp({ url: config.smtp!.url, allowInsecure: config.smtp!.allowInsecure }, config.from, msg);
        },
      };
    default:
      return {
        kind: 'none',
        enabled: false,
        async send() {
          // EMAIL_TRANSPORT=none: notifications stay in the app.
        },
      };
  }
}
