import { timingSafeEqual } from 'node:crypto';
import type { GitHubChangedFile, GitHubFileStatus } from '../github/client.js';

export type ParsedGitLabWebhook =
  | {
      kind: 'merge_request';
      projectId: number;
      action: 'open' | 'update' | 'reopen' | 'merge';
      merged: boolean;
      repo: string;
      branch: string;
      defaultBranch: string;
      mrIid: number;
      mrTitle: string;
      mrUrl: string;
      headSha: string;
      actor?: string;
    }
  | {
      kind: 'push';
      projectId: number;
      repo: string;
      branch: string;
      defaultBranch: string;
      beforeSha: string;
      afterSha: string;
      commitTitle?: string;
      commitUrl?: string;
      actor?: string;
    };

export interface GitLabClientOptions {
  baseUrl: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

const MAX_PATCH_CHARS = 12_000;
const ALL_ZEROS_RE = /^0+$/;

/**
 * Verifies GitLab's `X-Gitlab-Token` header against the configured webhook secret
 * using constant-time comparison.
 */
export function verifyGitLabToken(headerToken: string | undefined, secret: string): boolean {
  if (!secret || !headerToken) return false;
  const expected = Buffer.from(secret, 'utf8');
  const actual = Buffer.from(headerToken, 'utf8');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function normalizeGitLabDiffs(rawDiffs: unknown): GitHubChangedFile[] {
  if (!Array.isArray(rawDiffs)) return [];
  const files: GitHubChangedFile[] = [];
  for (const item of rawDiffs) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const filePath =
      typeof rec.new_path === 'string' && rec.new_path.trim()
        ? rec.new_path.trim()
        : typeof rec.old_path === 'string' && rec.old_path.trim()
          ? rec.old_path.trim()
          : '';
    if (!filePath) continue;
    let status: GitHubFileStatus = 'modified';
    if (rec.new_file === true) status = 'added';
    else if (rec.deleted_file === true) status = 'removed';
    else if (rec.renamed_file === true) status = 'renamed';
    let patch: string | undefined;
    if (typeof rec.diff === 'string' && rec.diff.length > 0 && !rec.diff.includes('\0')) {
      patch = rec.diff.length > MAX_PATCH_CHARS ? `${rec.diff.slice(0, MAX_PATCH_CHARS)}\n...[truncated]` : rec.diff;
    }
    files.push({
      path: filePath,
      status,
      ...(patch ? { patch } : {}),
    });
    if (files.length >= 200) break;
  }
  return files;
}

/**
 * Parses GitLab `Merge Request Hook` and default-branch `Push Hook` webhook payloads.
 */
export function parseGitLabWebhookPayload(
  eventHeader: string,
  payload: unknown,
): ParsedGitLabWebhook | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const project = p.project as Record<string, unknown> | undefined;
  const projectId =
    typeof project?.id === 'number' && Number.isSafeInteger(project.id) && project.id > 0
      ? project.id
      : null;
  const repo = typeof project?.path_with_namespace === 'string' ? project.path_with_namespace.trim() : '';
  const defaultBranch = typeof project?.default_branch === 'string' ? project.default_branch.trim() : '';
  if (!projectId || !repo || !defaultBranch) return null;

  const user = p.user as Record<string, unknown> | undefined;
  const actor =
    typeof user?.username === 'string' && user.username
      ? user.username
      : typeof p.user_username === 'string' && p.user_username
        ? p.user_username
        : undefined;

  if (eventHeader === 'Merge Request Hook') {
    const attrs = p.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    const rawAction = typeof attrs.action === 'string' ? attrs.action : '';
    const state = typeof attrs.state === 'string' ? attrs.state : '';
    if (rawAction === 'close' || rawAction === 'closed') return null;
    if (rawAction !== 'open' && rawAction !== 'update' && rawAction !== 'reopen' && rawAction !== 'merge') {
      return null;
    }
    const merged = rawAction === 'merge' || state === 'merged';
    const mrIid = typeof attrs.iid === 'number' && Number.isSafeInteger(attrs.iid) ? attrs.iid : null;
    const lastCommit = attrs.last_commit as Record<string, unknown> | undefined;
    const headSha =
      typeof lastCommit?.id === 'string' && lastCommit.id
        ? lastCommit.id
        : typeof attrs.merge_commit_sha === 'string'
          ? attrs.merge_commit_sha
          : '';
    const branch = typeof attrs.target_branch === 'string' ? attrs.target_branch : defaultBranch;
    const mrTitle = typeof attrs.title === 'string' ? attrs.title : `MR !${mrIid ?? ''}`;
    const mrUrl = typeof attrs.url === 'string' ? attrs.url : '';
    if (!mrIid || !headSha) return null;
    return {
      kind: 'merge_request',
      projectId,
      action: rawAction,
      merged,
      repo,
      branch,
      defaultBranch,
      mrIid,
      mrTitle,
      mrUrl,
      headSha,
      ...(actor ? { actor } : {}),
    };
  }

  if (eventHeader === 'Push Hook') {
    const ref = typeof p.ref === 'string' ? p.ref : '';
    if (ref !== `refs/heads/${defaultBranch}`) return null;
    const afterSha = typeof p.after === 'string' ? p.after : '';
    if (!afterSha || ALL_ZEROS_RE.test(afterSha)) return null;
    const beforeSha = typeof p.before === 'string' ? p.before : '';
    const commits = Array.isArray(p.commits) ? (p.commits as Array<Record<string, unknown>>) : [];
    const headCommit = commits.length > 0 ? commits[commits.length - 1] : undefined;
    const commitTitle =
      typeof headCommit?.message === 'string' ? headCommit.message.split('\n')[0]!.trim() : undefined;
    const commitUrl = typeof headCommit?.url === 'string' ? headCommit.url : undefined;
    return {
      kind: 'push',
      projectId,
      repo,
      branch: defaultBranch,
      defaultBranch,
      beforeSha,
      afterSha,
      ...(commitTitle ? { commitTitle } : {}),
      ...(commitUrl ? { commitUrl } : {}),
      ...(actor ? { actor } : {}),
    };
  }

  return null;
}

export class GitLabClient {
  private readonly baseUrl: string;
  private readonly accessToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(opts: GitLabClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.accessToken = opts.accessToken;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.userAgent = opts.userAgent ?? 'distral-docs-gitlab-sync';
  }

  private async request(method: string, apiPath: string, body?: unknown): Promise<Response> {
    return this.fetchImpl(`${this.baseUrl}/api/v4${apiPath}`, {
      method,
      headers: {
        'private-token': this.accessToken,
        accept: 'application/json',
        'user-agent': this.userAgent,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  }

  async getMergeRequestFiles(projectId: number, mrIid: number): Promise<GitHubChangedFile[]> {
    const res = await this.request('GET', `/projects/${projectId}/merge_requests/${mrIid}/changes`);
    if (!res.ok) {
      throw new Error(`GitLab MR changes request failed (${res.status})`);
    }
    const data = (await res.json()) as { changes?: unknown };
    return normalizeGitLabDiffs(data.changes);
  }

  async getCommitFiles(projectId: number, sha: string): Promise<GitHubChangedFile[]> {
    const res = await this.request(
      'GET',
      `/projects/${projectId}/repository/commits/${encodeURIComponent(sha)}/diff`,
    );
    if (!res.ok) {
      throw new Error(`GitLab commit diff request failed (${res.status})`);
    }
    return normalizeGitLabDiffs(await res.json());
  }

  async getCompareFiles(projectId: number, from: string, to: string): Promise<GitHubChangedFile[]> {
    if (!from || ALL_ZEROS_RE.test(from)) {
      return this.getCommitFiles(projectId, to);
    }
    const res = await this.request(
      'GET',
      `/projects/${projectId}/repository/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    );
    if (res.status === 404) {
      return this.getCommitFiles(projectId, to);
    }
    if (!res.ok) {
      throw new Error(`GitLab compare request failed (${res.status})`);
    }
    const data = (await res.json()) as { diffs?: unknown };
    return normalizeGitLabDiffs(data.diffs);
  }

  async upsertMrNote(projectId: number, mrIid: number, body: string, marker: string): Promise<void> {
    const base = `/projects/${projectId}/merge_requests/${mrIid}/notes`;
    const listRes = await this.request('GET', `${base}?per_page=100`);
    if (!listRes.ok) {
      throw new Error(`GitLab list MR notes failed (${listRes.status})`);
    }
    const notes = (await listRes.json()) as Array<{ id?: unknown; body?: unknown }>;
    const existing = Array.isArray(notes)
      ? notes.find((n) => typeof n.id === 'number' && typeof n.body === 'string' && n.body.includes(marker))
      : undefined;
    if (existing && typeof existing.id === 'number') {
      const putRes = await this.request('PUT', `${base}/${existing.id}`, { body });
      if (!putRes.ok) {
        throw new Error(`GitLab update MR note failed (${putRes.status})`);
      }
      return;
    }
    const postRes = await this.request('POST', base, { body });
    if (!postRes.ok) {
      throw new Error(`GitLab create MR note failed (${postRes.status})`);
    }
  }
}
