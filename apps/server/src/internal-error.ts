import { randomUUID } from 'node:crypto';
import { currentRequestId, logger } from './observability/logger.js';

export interface InternalErrorBody {
  code: 'INTERNAL_ERROR';
  message: string;
  request_id: string;
}

/**
 * Log an unexpected error in full and return a body that is safe to send to a
 * client: a generic message plus a request ID that matches the log line.
 * Raw exception text can carry file paths, SQL and other internals (ATR-69).
 */
export function internalError(err: unknown, where: string): InternalErrorBody {
  // The same ID as the request's X-Request-Id header and access log line.
  const requestId = currentRequestId() ?? randomUUID();
  logger.error('internal error', { where, err, request_id: requestId });
  return {
    code: 'INTERNAL_ERROR',
    message: `Internal server error. Quote request ID ${requestId} when reporting this.`,
    request_id: requestId,
  };
}
