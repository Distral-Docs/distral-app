import { ApiError } from '../api';

export interface BootErrorState {
  kind: 'offline' | 'failed' | 'waking';
  retryAfter?: number;
  redirectToLogin?: boolean;
}

export function classifyBootError(
  err: unknown,
  options: { cloudWorkspace: boolean },
): BootErrorState {
  if (err instanceof TypeError) {
    return { kind: 'offline' };
  }
  if (err instanceof ApiError) {
    if (err.status === 401 && options.cloudWorkspace) {
      return { kind: 'failed', redirectToLogin: true };
    }
    if (err.status === 503 && (err.code === 'workspace_waking' || err.code === 'workspace_starting')) {
      return { kind: 'waking', retryAfter: err.retryAfter ?? 3 };
    }
  }
  return { kind: 'failed' };
}
