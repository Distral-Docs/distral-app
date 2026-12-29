import { createHmac, createSign, timingSafeEqual } from 'node:crypto';

export type GitHubFileStatus = 'added' | 'modified' | 'removed' | 'renamed';

export interface GitHubChangedFile {
  path: string;
  status?: GitHubFileStatus;
  patch?: string;
}

export interface GitHubAppClientOptions {
  appId: string;
  privateKeyPem: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

export interface GitHubCheckRunInput {
  name: string;
  headSha: string;
  conclusion: 'success' | 'neutral' | 'action_required';
  title: string;
  summary: string;
  text?: string;
  detailsUrl?: string;
}

export type ParsedGitHubWebhook =
  | {
      kind: 'pull_request';
      installationId: number;
      action: 'opened' | 'synchronize' | 'reopened' | 'closed';
      merged: boolean;
      owner: string;
      repoName: string;
      repo: string;
      branch: string;
      defaultBranch: string;
      prNumber: number;
      prTitle: string;
      prUrl: string;
      headSha: string;
      actor?: string;
    }
  | {
      kind: 'push';
      installationId: number;
      owner: string;
      repoName: string;
      repo: string;
      branch: string;
      defaultBranch: string;
      beforeSha: string;
      afterSha: string;
      commitTitle?: string;
      commitUrl?: string;
      actor?: string;
    };

const MAX_PATCH_CHARS = 12_000;
const SIG_RE = /^sha256=([0-9a-f]{64})$/i;
const ALL_ZEROS_RE = /^0+$/;

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

/**
 * Verifies GitHub's X-Hub-Signature-256 HMAC header against the raw request body
 * using constant-time comparison.
 */
export function verifyGitHubSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const match = SIG_RE.exec(signatureHeader.trim());
  if (!match) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const actual = Buffer.from(match[1]!, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Signs a short-lived RS256 GitHub App JWT (iat = now - 60s, exp = now + 540s).
 */
export function createGitHubAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({
      iat: nowSec - 60,
      exp: nowSec + 540,
      iss: appId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKeyPem, 'base64url');
  return `${signingInput}.${signature}`;
}

function normalizeStatus(value: unknown): GitHubFileStatus | undefined {
  if (value === 'added' || value === 'modified' || value === 'removed' || value === 'renamed') {
    return value;
  }
  return undefined;
}

function normalizeFiles(rawFiles: unknown): GitHubChangedFile[] {
  if (!Array.isArray(rawFiles)) return [];
  const files: GitHubChangedFile[] = [];
  for (const item of rawFiles) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.filename !== 'string' || !rec.filename.trim()) continue;
    const status = normalizeStatus(rec.status);
    let patch: string | undefined;
    if (typeof rec.patch === 'string' && rec.patch.length > 0 && !rec.patch.includes('\0')) {
      patch = rec.patch.length > MAX_PATCH_CHARS ? `${rec.patch.slice(0, MAX_PATCH_CHARS)}\n...[truncated]` : rec.patch;
    }
    files.push({
      path: rec.filename.trim(),
      ...(status ? { status } : {}),
      ...(patch ? { patch } : {}),
    });
    if (files.length >= 200) break;
  }
  return files;
}

function splitFullName(fullName: string): { owner: string; repoName: string } | null {
  const parts = fullName.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { owner: parts[0], repoName: parts[1] };
}

/**
 * Normalizes `pull_request` (opened/synchronize/reopened/merged) and default-branch `push`
 * webhook payloads. Returns null for events/actions that should be ignored.
 */
export function parseGitHubWebhookPayload(
  eventName: string,
  payload: unknown,
): ParsedGitHubWebhook | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const installation = p.installation as Record<string, unknown> | undefined;
  const installationId =
    typeof installation?.id === 'number' && Number.isSafeInteger(installation.id) && installation.id > 0
      ? installation.id
      : null;
  const repository = p.repository as Record<string, unknown> | undefined;
  const fullName = typeof repository?.full_name === 'string' ? repository.full_name : '';
  const defaultBranch = typeof repository?.default_branch === 'string' ? repository.default_branch : '';
  const split = splitFullName(fullName);
  if (!installationId || !split || !defaultBranch) return null;

  const sender = p.sender as Record<string, unknown> | undefined;
  const actor = typeof sender?.login === 'string' && sender.login ? sender.login : undefined;

  if (eventName === 'pull_request') {
    const action = p.action;
    if (action !== 'opened' && action !== 'synchronize' && action !== 'reopened' && action !== 'closed') {
      return null;
    }
    const pr = p.pull_request as Record<string, unknown> | undefined;
    if (!pr) return null;
    const merged = action === 'closed' && pr.merged === true;
    if (action === 'closed' && !merged) return null;
    const prNumber = typeof pr.number === 'number' && Number.isSafeInteger(pr.number) ? pr.number : null;
    const head = pr.head as Record<string, unknown> | undefined;
    const base = pr.base as Record<string, unknown> | undefined;
    const headSha = typeof head?.sha === 'string' ? head.sha : '';
    const branch = typeof base?.ref === 'string' ? base.ref : defaultBranch;
    const prTitle = typeof pr.title === 'string' ? pr.title : `PR #${prNumber ?? ''}`;
    const prUrl = typeof pr.html_url === 'string' ? pr.html_url : '';
    if (!prNumber || !headSha) return null;
    return {
      kind: 'pull_request',
      installationId,
      action,
      merged,
      owner: split.owner,
      repoName: split.repoName,
      repo: fullName,
      branch,
      defaultBranch,
      prNumber,
      prTitle,
      prUrl,
      headSha,
      ...(actor ? { actor } : {}),
    };
  }

  if (eventName === 'push') {
    const ref = typeof p.ref === 'string' ? p.ref : '';
    if (ref !== `refs/heads/${defaultBranch}`) return null;
    const afterSha = typeof p.after === 'string' ? p.after : '';
    if (!afterSha || ALL_ZEROS_RE.test(afterSha)) return null;
    const beforeSha = typeof p.before === 'string' ? p.before : '';
    const headCommit = p.head_commit as Record<string, unknown> | undefined;
    const commitTitle =
      typeof headCommit?.message === 'string' ? headCommit.message.split('\n')[0]!.trim() : undefined;
    const commitUrl = typeof headCommit?.url === 'string' ? headCommit.url : undefined;
    return {
      kind: 'push',
      installationId,
      owner: split.owner,
      repoName: split.repoName,
      repo: fullName,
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

export class GitHubAppClient {
  private readonly appId: string;
  private readonly privateKeyPem: string;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;
  private readonly tokenCache = new Map<number, { token: string; expiresAtMs: number }>();

  constructor(opts: GitHubAppClientOptions) {
    this.appId = opts.appId;
    this.privateKeyPem = opts.privateKeyPem;
    this.apiBaseUrl = (opts.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.userAgent = opts.userAgent ?? 'distral-docs-github-app';
  }

  private async request(
    token: string,
    method: string,
    apiPath: string,
    body?: unknown,
  ): Promise<Response> {
    const res = await this.fetchImpl(`${this.apiBaseUrl}${apiPath}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': this.userAgent,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    return res;
  }

  async getInstallationToken(installationId: number): Promise<string> {
    const cached = this.tokenCache.get(installationId);
    if (cached && cached.expiresAtMs - 120_000 > Date.now()) {
      return cached.token;
    }
    const appJwt = createGitHubAppJwt(this.appId, this.privateKeyPem);
    const res = await this.request(appJwt, 'POST', `/app/installations/${installationId}/access_tokens`);
    if (!res.ok) {
      throw new Error(`GitHub installation token request failed (${res.status})`);
    }
    const data = (await res.json()) as { token?: unknown; expires_at?: unknown };
    if (typeof data.token !== 'string' || !data.token) {
      throw new Error('GitHub installation token response missing token');
    }
    const expiresAtMs =
      typeof data.expires_at === 'string' && !Number.isNaN(Date.parse(data.expires_at))
        ? Date.parse(data.expires_at)
        : Date.now() + 50 * 60 * 1000;
    this.tokenCache.set(installationId, { token: data.token, expiresAtMs });
    return data.token;
  }

  async getPullRequestFiles(
    installationId: number,
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<GitHubChangedFile[]> {
    const token = await this.getInstallationToken(installationId);
    const res = await this.request(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?per_page=100`,
    );
    if (!res.ok) {
      throw new Error(`GitHub PR files request failed (${res.status})`);
    }
    return normalizeFiles(await res.json());
  }

  async getCommitFiles(
    installationId: number,
    owner: string,
    repo: string,
    sha: string,
  ): Promise<GitHubChangedFile[]> {
    const token = await this.getInstallationToken(installationId);
    const res = await this.request(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}`,
    );
    if (!res.ok) {
      throw new Error(`GitHub commit files request failed (${res.status})`);
    }
    const data = (await res.json()) as { files?: unknown };
    return normalizeFiles(data.files);
  }

  async getCompareFiles(
    installationId: number,
    owner: string,
    repo: string,
    base: string,
    head: string,
  ): Promise<GitHubChangedFile[]> {
    if (!base || ALL_ZEROS_RE.test(base)) {
      return this.getCommitFiles(installationId, owner, repo, head);
    }
    const token = await this.getInstallationToken(installationId);
    const res = await this.request(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
    );
    if (res.status === 404) {
      return this.getCommitFiles(installationId, owner, repo, head);
    }
    if (!res.ok) {
      throw new Error(`GitHub compare request failed (${res.status})`);
    }
    const data = (await res.json()) as { files?: unknown };
    return normalizeFiles(data.files);
  }

  async upsertPrComment(
    installationId: number,
    owner: string,
    repo: string,
    prNumber: number,
    body: string,
    marker: string,
  ): Promise<void> {
    const token = await this.getInstallationToken(installationId);
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const listRes = await this.request(token, 'GET', `${base}/issues/${prNumber}/comments?per_page=100`);
    if (!listRes.ok) {
      throw new Error(`GitHub list PR comments failed (${listRes.status})`);
    }
    const comments = (await listRes.json()) as Array<{ id?: unknown; body?: unknown }>;
    const existing = Array.isArray(comments)
      ? comments.find((c) => typeof c.id === 'number' && typeof c.body === 'string' && c.body.includes(marker))
      : undefined;
    if (existing && typeof existing.id === 'number') {
      const patchRes = await this.request(token, 'PATCH', `${base}/issues/comments/${existing.id}`, { body });
      if (!patchRes.ok) {
        throw new Error(`GitHub update PR comment failed (${patchRes.status})`);
      }
      return;
    }
    const createRes = await this.request(token, 'POST', `${base}/issues/${prNumber}/comments`, { body });
    if (!createRes.ok) {
      throw new Error(`GitHub create PR comment failed (${createRes.status})`);
    }
  }

  async createCheckRun(
    installationId: number,
    owner: string,
    repo: string,
    input: GitHubCheckRunInput,
  ): Promise<void> {
    const token = await this.getInstallationToken(installationId);
    const res = await this.request(
      token,
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/check-runs`,
      {
        name: input.name,
        head_sha: input.headSha,
        status: 'completed',
        conclusion: input.conclusion,
        ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
        output: {
          title: input.title,
          summary: input.summary,
          ...(input.text ? { text: input.text } : {}),
        },
      },
    );
    if (!res.ok) {
      throw new Error(`GitHub create check run failed (${res.status})`);
    }
  }
}
