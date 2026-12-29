import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api';
import { classifyBootError } from '../src/ui/boot-error';

describe('classifyBootError', () => {
  it('treats 503 workspace_waking as a waking boot state with Retry-After', () => {
    const err = new ApiError(503, { code: 'workspace_waking', message: 'Please try again', retryAfter: 5 });
    expect(classifyBootError(err, { cloudWorkspace: true })).toEqual({ kind: 'waking', retryAfter: 5 });
  });

  it('treats 503 workspace_starting without Retry-After as waking with a 3s default', () => {
    const err = new ApiError(503, { code: 'workspace_starting', message: 'Starting' });
    expect(classifyBootError(err, { cloudWorkspace: true })).toEqual({ kind: 'waking', retryAfter: 3 });
  });

  it('keeps 503 workspace_error as failed', () => {
    const err = new ApiError(503, { code: 'workspace_error', message: 'Unavailable' });
    expect(classifyBootError(err, { cloudWorkspace: true })).toEqual({ kind: 'failed' });
  });

  it('redirects 401 to login only for Cloud workspaces', () => {
    const err = new ApiError(401, { code: 'unauthorized', message: 'Sign in' });
    expect(classifyBootError(err, { cloudWorkspace: true })).toEqual({
      kind: 'failed',
      redirectToLogin: true,
    });
    expect(classifyBootError(err, { cloudWorkspace: false })).toEqual({ kind: 'failed' });
  });

  it('treats 404 as a workspace this account can’t open, only on Cloud', () => {
    const err = new ApiError(404, { message: 'Not found' });
    expect(classifyBootError(err, { cloudWorkspace: true })).toEqual({ kind: 'no_access' });
    expect(classifyBootError(err, { cloudWorkspace: false })).toEqual({ kind: 'failed' });
  });

  it('treats TypeError as offline', () => {
    expect(classifyBootError(new TypeError('Failed to fetch'), { cloudWorkspace: true })).toEqual({
      kind: 'offline',
    });
  });
});
