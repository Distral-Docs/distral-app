import { AsyncLocalStorage } from 'node:async_hooks';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Per-request context, so any log line or error body can carry the request ID. */
export interface RequestContext {
  requestId: string;
}
export const requestContext = new AsyncLocalStorage<RequestContext>();

export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return { message: String(err) };
}

/**
 * One JSON object per line on stdout (stderr for errors), which log shippers
 * read without parsing rules. LOG_FORMAT=text gives a readable line for local
 * development; LOG_LEVEL sets the threshold (default info).
 */
export class Logger {
  constructor(
    private readonly options: { format: 'json' | 'text'; level: LogLevel; write?: (line: string, level: LogLevel) => void } = {
      format: 'json',
      level: 'info',
    },
  ) {}

  log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}): void {
    if (LEVELS[level] < LEVELS[this.options.level]) return;
    const requestId = fields.request_id ?? currentRequestId();
    const entry: Record<string, unknown> = {
      time: new Date().toISOString(),
      level,
      msg,
      ...(requestId ? { request_id: requestId } : {}),
      ...fields,
    };
    if (entry.err !== undefined) entry.err = serializeError(entry.err);
    let line: string;
    if (this.options.format === 'text') {
      const { time, level: lv, msg: m, ...rest } = entry;
      const extra = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : '';
      line = `${time} ${String(lv).toUpperCase()} ${m}${extra}`;
    } else {
      line = JSON.stringify(entry);
    }
    if (this.options.write) this.options.write(line, level);
    else if (level === 'error' || level === 'warn') process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.log('debug', msg, fields);
  }
  info(msg: string, fields?: Record<string, unknown>): void {
    this.log('info', msg, fields);
  }
  warn(msg: string, fields?: Record<string, unknown>): void {
    this.log('warn', msg, fields);
  }
  error(msg: string, fields?: Record<string, unknown>): void {
    this.log('error', msg, fields);
  }
}

function parseLevel(raw: string | undefined): LogLevel {
  const v = (raw ?? '').toLowerCase();
  return v === 'debug' || v === 'warn' || v === 'error' ? v : 'info';
}

/** The process-wide logger, configured from LOG_FORMAT and LOG_LEVEL. */
export const logger = new Logger({
  format: (process.env.LOG_FORMAT ?? '').toLowerCase() === 'text' ? 'text' : 'json',
  level: parseLevel(process.env.LOG_LEVEL),
});
