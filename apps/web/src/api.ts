import { withBase } from './ui/base-path';

export interface AuthMeResponse {
  authenticated: boolean;
  /** True on public read-only preview deployments (demo.distral.app). */
  read_only_demo?: boolean;
  auth_mode: 'local' | 'oidc';
  /** True on a fresh self-hosted install before the admin account has been created. */
  setup_required?: boolean;
  /** True when /setup requires the one-time token printed in server logs (non-localhost BASE_URL). */
  setup_token_required?: boolean;
  /** Source of the active local admin password when signed in under local auth mode. */
  local_password_managed_by?: 'env' | 'db' | 'legacy_file' | 'unclaimed';
  /** Present when people sign in through an OIDC provider. */
  oidc?: { provider_name: string; start_url: string };
  principal?: {
    subject: string;
    clientId: string;
    scopes: string[];
    workspaces: string[];
    writeWorkspaces?: string[];
    actorType?: 'agent' | 'human';
    userId?: string;
    role?: UserRole;
  };
  llm_assist: {
    enabled: boolean;
    provider: string;
    model: string | null;
    data_flow_disclosure: string;
  };
}

export type UserRole = 'owner' | 'admin' | 'editor' | 'viewer';

export interface WorkspaceGrant {
  workspace: string;
  access: 'read' | 'write';
}

export interface DistralUser {
  id: string;
  subject: string | null;
  email: string | null;
  display_name: string | null;
  role: UserRole;
  status: 'invited' | 'active' | 'deactivated';
  invited_by: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  grants: WorkspaceGrant[];
}

export interface PageTreeNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  page_id?: string;
  title?: string;
  workspace?: string;
  page_type?: string;
  status?: string;
  updated_at?: string;
  revision?: string;
  children?: PageTreeNode[];
}

export interface SourceRef {
  type: 'linear_issue' | 'pr' | 'url' | 'raw_capture' | 'commit' | 'other';
  ref: string;
  title?: string;
  url?: string;
}

export interface SupersededDecision {
  date: string;
  replaced: string;
  with: string;
  rationale?: string;
  source?: string;
}

export interface PageFrontmatter {
  id: string;
  title: string;
  workspace: string;
  page_type: string;
  status: string;
  tags: string[];
  created_at: string;
  updated_at: string;
  sources: SourceRef[];
  related: string[];
  supersedes: string[];
  superseded_by: string | null;
  superseded_decisions: SupersededDecision[];
  /** Typed properties declared in _schema/ontology.yaml. */
  properties?: Record<string, PropertyValue>;
  /** Typed relations to other pages. */
  relations?: Array<{ rel: string; to: string }>;
  verified_at?: string;
  verified_by?: string;
  review_interval_days?: number;
  last_modified_by?: {
    actor: string;
    client: string;
    task_ref?: string;
  };
}

export interface LinkRecord {
  source_path: string;
  target_path: string;
  link_type: string;
}

export interface RevisionSummary {
  commitSha: string;
  authorName: string;
  authorEmail: string;
  committedAt: string;
  subject: string;
  trailers: Record<string, string[]>;
  changedFiles: string[];
}

export interface RevisionDetail extends RevisionSummary {
  body: string;
  diff: string;
}

export interface PageReadResponse {
  page_path: string;
  page_id: string;
  frontmatter: PageFrontmatter;
  content_markdown: string;
  revision: string;
  content_hash: string;
  backlinks: LinkRecord[];
  outgoing_links: LinkRecord[];
  recent_revisions?: RevisionSummary[];
  /** Server-computed with the workspace policy's default interval. Missing on older servers. */
  freshness?: FreshnessEvaluation;
}

export interface SearchHit {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  page_type: string;
  status: string;
  heading_path: string;
  snippet: string;
  score: number;
  updated_at: string;
  revision: string;
  is_raw: boolean;
}

export interface AuditRecord {
  id: string;
  timestamp: string;
  actor: string;
  client: string;
  subject: string;
  operation: string;
  workspace: string;
  pageIds: string[];
  pagePaths: string[];
  sources: SourceRef[];
  commitSha?: string;
  outcome: 'committed' | 'rejected' | 'conflict' | 'staged';
  errorCode?: string;
  summary: string;
  /** Display name of the user behind the credential (activity feed only). */
  user_name?: string;
}

export interface ConflictHunk {
  section_heading: string;
  reason: 'overlapping_section_edit' | 'human_lock_violation';
  base_content: string;
  current_content: string;
  incoming_content: string;
}

export interface ChangeProposal {
  id: string;
  status: 'pending_review' | 'approved' | 'rejected';
  operation: 'create' | 'update' | 'link' | 'supersede';
  workspace: string;
  target_path: string;
  base_revision: string | null;
  base_content_hash: string | null;
  proposed_title: string;
  proposed_markdown: string;
  unified_diff: string;
  conflicts: ConflictHunk[];
  derived_mermaid_diagram: string | null;
  provider_metadata: {
    mode: 'deterministic' | 'llm_assisted';
    provider?: string;
    model?: string;
    data_flow_disclosure: string;
  };
  created_at: string;
  created_by: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_note: string | null;
  committed_revision: string | null;
}

/** A confidential OAuth client an admin created (for connectors such as Gemini Enterprise). */
export interface OAuthClientMetadata {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  token_endpoint_auth_method: string;
  created_at: string;
}

export interface OAuthEndpoints {
  mcp_url: string;
  authorization_url: string;
  token_url: string;
  scopes: string;
}

export interface ConnectRelaySetting {
  mode: 'allow' | 'deny';
  source: 'admin' | 'default';
  default: 'allow' | 'deny';
  updated_at: string | null;
  origins: string[];
}

export interface PatMetadata {
  id: string;
  label: string;
  subject: string;
  client_id: string;
  scopes: string[];
  workspaces: string[];
  task_policy_id: string | null;
  actor_type: 'agent' | 'human';
  created_at: string;
  expires_at: number | null;
  revoked_at: number | null;
}

export interface PageComment {
  id: string;
  page_path: string;
  workspace: string;
  section_heading: string | null;
  quote_text: string | null;
  body: string;
  suggested_markdown: string | null;
  author: string;
  status: 'open' | 'resolved' | 'merged';
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  merged_revision: string | null;
}

export interface RawCaptureResponse {
  raw_path: string;
  title: string;
  raw: string;
  content_hash: string;
  revision: string;
  updated_at: string;
}

export type TriageBucket = 'active_canon' | 'synthesize' | 'zombie';

export interface AnalyzedImportItem {
  id: string;
  filename: string;
  title: string;
  suggested_path: string;
  suggested_action: TriageBucket;
  recommended_page_type: string;
  tags: string[];
  word_count: number;
  reason: string;
  overlap_target_path: string | null;
  overlap_target_title: string | null;
  overlap_score: number;
  markdown: string;
  warnings: string[];
}

export interface ImportExecuteItem {
  title: string;
  markdown: string;
  action: 'active_canon' | 'synthesize' | 'archive' | 'skip';
  target_path: string;
  page_type?: string;
  tags?: string[];
}

export interface ImportExecuteResult {
  created: string[];
  proposals_created: string[];
  archived: string[];
  skipped: number;
}

export type PropertyValue = string | number | boolean | string[];
export type PropertyType = 'string' | 'number' | 'boolean' | 'date' | 'enum' | 'string_list' | 'page_ref';

export interface PropertyDefinition {
  type: PropertyType;
  description?: string;
  values?: string[];
}

export interface OntologyType {
  description?: string;
  properties: Record<string, PropertyDefinition>;
  required_properties: string[];
  additional_properties: boolean;
  required_sections: string[];
}

export interface OntologyRelation {
  description?: string;
  from: string[];
  to: string[];
  inverse?: string;
  max?: number;
}

export interface Ontology {
  version: number;
  enforcement: 'reject' | 'warn';
  types: Record<string, OntologyType | undefined>;
  relations: Record<string, OntologyRelation>;
}

export interface SchemaResponse {
  allowed_page_types: string[];
  workspaces: Array<{
    slug: string;
    name: string;
    description?: string;
    /** False for a folder that holds pages but isn't in _schema/taxonomy.yaml. */
    declared?: boolean;
    page_count?: number;
  }>;
  tags: string[];
  ontology: Ontology | null;
  ontology_summary: string | null;
}

export interface OntologyIssue {
  field: string;
  code: string;
  message: string;
  allowed?: string[];
}

export interface ValidateResponse {
  has_ontology: boolean;
  enforcement: 'reject' | 'warn' | null;
  issues: OntologyIssue[];
}

export interface GraphNode {
  path: string;
  page_id: string;
  title: string;
  workspace: string;
  page_type: string;
  status: string;
  updated_at: string;
}

export type GraphEdgeKind = 'relation' | 'related' | 'supersedes' | 'wikilink';

export interface GraphEdge {
  source: string;
  target: string;
  kind: GraphEdgeKind;
  rel?: string;
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  unresolved: Array<{ source: string; target: string; kind: string }>;
}

export interface FreshnessEvaluation {
  state: 'verified' | 'due_soon' | 'stale' | 'active' | 'inactive';
  verified: boolean;
  verified_at: string | null;
  verified_by: string | null;
  review_interval_days: number;
  expires_at: string | null;
  days_remaining: number | null;
  days_since_update: number | null;
}

export interface FreshnessPageEntry {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  page_type: string;
  status: string;
  updated_at: string;
  /** The revision the freshness was computed from; verify against it. */
  revision?: string;
  freshness: FreshnessEvaluation;
}

export interface FreshnessReportResponse {
  default_review_interval_days: number;
  summary: {
    total: number;
    verified: number;
    active: number;
    due_soon: number;
    stale: number;
    inactive: number;
  };
  pages: FreshnessPageEntry[];
}

export interface UploadedAssetResponse {
  asset_path: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  content_hash: string;
  /** Uploads wait outside Git until a page that uses them is saved. */
  staged: true;
}

export interface TrashItem {
  trash_path: string;
  original_path: string;
  page_id: string;
  title: string;
  workspace: string;
  deleted_at: string | null;
  deleted_by: string | null;
  revision: string;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(status: number, payload: { code?: string; message?: string; details?: Record<string, unknown> }) {
    super(payload.message || `Request failed (${status})`);
    this.code = payload.code || 'API_ERROR';
    this.status = status;
    this.details = payload.details;
  }
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(withBase(url), {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new ApiError(res.status, {
      code: typeof json.code === 'string' ? json.code : undefined,
      message: typeof json.message === 'string' ? json.message : undefined,
      details:
        typeof json.details === 'object' && json.details
          ? (json.details as Record<string, unknown>)
          : undefined,
    });
  }
  return json as T;
}

/** A read-only share link, as the owner sees it. The token itself is shown only when it's made. */
export interface PageShare {
  id: string;
  page_id: string;
  page_path: string;
  workspace: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  status: 'active' | 'expired' | 'revoked';
}

/** What a share link shows: one page. */
export interface SharedPageResponse {
  share_id: string;
  title: string;
  page_type: string;
  updated_at: string;
  content_markdown: string;
  expires_at: string | null;
}

export const api = {
  me: () => apiFetch<AuthMeResponse>('/api/auth/me'),
  setup: (body: { username: string; password: string; token?: string }) =>
    apiFetch<{ authenticated: boolean }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { username?: string; password?: string; pat?: string }) =>
    apiFetch<{ authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  changePassword: (body: { current_password: string; new_password: string }) =>
    apiFetch<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => apiFetch<{ ok: boolean; logout_url?: string }>('/api/auth/logout', { method: 'POST' }),
  tree: (workspace?: string) =>
    apiFetch<{ root_path: string; pages: PageTreeNode[]; total_pages: number }>(
      workspace ? `/api/tree?workspace=${encodeURIComponent(workspace)}` : '/api/tree',
    ),
  search: (q: string, opts?: { workspace?: string; include_raw?: boolean }) => {
    const params = new URLSearchParams({ q });
    if (opts?.workspace) params.set('workspace', opts.workspace);
    if (opts?.include_raw) params.set('include_raw', 'true');
    return apiFetch<{ hits: SearchHit[]; total: number }>(`/api/search?${params.toString()}`);
  },
  listShares: (pagePath: string) =>
    apiFetch<{ shares: PageShare[] }>(`/api/shares?path=${encodeURIComponent(pagePath)}`),
  createShare: (body: { page_path: string; expires_in_days?: number }) =>
    apiFetch<{ share: PageShare; token: string; url: string }>('/api/shares', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeShare: (id: string) =>
    apiFetch<{ share: PageShare }>(`/api/shares/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  /** Public: no session is sent, the token in the address is the permission. */
  readSharedPage: (token: string) =>
    apiFetch<SharedPageResponse>(`/s/${encodeURIComponent(token)}/content`, { credentials: 'omit' }),
  readPage: (pagePath: string) =>
    apiFetch<PageReadResponse>(`/api/page?path=${encodeURIComponent(pagePath)}`),
  createPage: (body: {
    page_path: string;
    title: string;
    workspace?: string;
    page_type?: string;
    status?: string;
    tags?: string[];
    content_markdown: string;
    change_summary?: string;
    properties?: Record<string, PropertyValue>;
    relations?: Array<{ rel: string; to: string }>;
    review_interval_days?: number;
  }) =>
    apiFetch<{ page_id: string; page_path: string; revision: string }>('/api/page', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updatePage: (body: {
    page_path: string;
    expected_revision: string;
    title?: string;
    page_type?: string;
    status?: string;
    tags?: string[];
    content_markdown: string;
    change_summary?: string;
    properties?: Record<string, PropertyValue>;
    relations?: Array<{ rel: string; to: string }>;
    review_interval_days?: number | null;
  }) =>
    apiFetch<{ page_id: string; page_path: string; revision: string }>('/api/page', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  movePage: (body: { page_path: string; expected_revision: string; new_path?: string; title?: string }) =>
    apiFetch<{
      page_id: string;
      page_path: string;
      previous_path: string;
      revision: string;
      updated_references: Array<{ page_path: string; count: number }>;
    }>('/api/page/move', { method: 'POST', body: JSON.stringify(body) }),
  deletePage: (body: { page_path: string; expected_revision: string }) =>
    apiFetch<{ page_id: string; page_path: string; trash_path: string; revision: string; linked_from: string[] }>(
      '/api/page/delete',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  listTrash: () => apiFetch<{ items: TrashItem[] }>('/api/trash'),
  restorePage: (body: { trash_path: string; restore_to?: string }) =>
    apiFetch<{ page_id: string; page_path: string; revision: string }>('/api/trash/restore', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  verifyPage: (body: {
    page_path: string;
    review_interval_days?: number;
    expected_revision?: string;
    note?: string;
  }) =>
    apiFetch<{
      page_id: string;
      page_path: string;
      revision: string;
      verified_at: string;
      verified_by: string;
      review_interval_days: number;
      freshness: FreshnessEvaluation;
    }>('/api/page/verify', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  freshness: (workspace?: string) =>
    apiFetch<FreshnessReportResponse>(
      workspace ? `/api/freshness?workspace=${encodeURIComponent(workspace)}` : '/api/freshness',
    ),
  uploadAsset: async (file: File, workspace: string): Promise<UploadedAssetResponse> => {
    const formData = new FormData();
    formData.append('workspace', workspace || 'default');
    formData.append('file', file);
    const res = await fetch(withBase('/api/assets'), {
      method: 'POST',
      credentials: 'include',
      body: formData,
    });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new ApiError(res.status, {
        code: typeof json.code === 'string' ? json.code : undefined,
        message: typeof json.message === 'string' ? json.message : 'Image upload failed',
        details:
          typeof json.details === 'object' && json.details
            ? (json.details as Record<string, unknown>)
            : undefined,
      });
    }
    return json as unknown as UploadedAssetResponse;
  },
  exportPageUrl: (pagePath: string) => withBase(`/api/export/page?path=${encodeURIComponent(pagePath)}`),
  exportBundleUrl: (opts?: { workspace?: string; format?: 'zip' | 'markdown' }) => {
    const params = new URLSearchParams();
    if (opts?.workspace) params.set('workspace', opts.workspace);
    if (opts?.format) params.set('format', opts.format);
    const qs = params.toString();
    return withBase(qs ? `/api/export/bundle?${qs}` : '/api/export/bundle');
  },
  schema: () => apiFetch<SchemaResponse>('/api/schema'),
  graph: () => apiFetch<GraphResponse>('/api/graph'),
  validatePage: (body: {
    page_path?: string;
    page_type: string;
    properties?: Record<string, PropertyValue>;
    relations?: Array<{ rel: string; to: string }>;
    content_markdown?: string;
  }, signal?: AbortSignal) =>
    apiFetch<ValidateResponse>('/api/page/validate', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  getRevision: (sha: string) =>
    apiFetch<{ mode: 'detail'; revision: RevisionDetail; audit_records: AuditRecord[] }>(
      `/api/revisions/${encodeURIComponent(sha)}`,
    ),
  activity: (limit = 40) =>
    apiFetch<{ entries: AuditRecord[] }>(`/api/activity?limit=${limit}`),
  proposals: (status?: string) =>
    apiFetch<{ proposals: ChangeProposal[] }>(
      status ? `/api/proposals?status=${encodeURIComponent(status)}` : '/api/proposals',
    ),
  resolveProposal: (
    id: string,
    body: { action: 'approve' | 'reject'; resolution_note?: string; override_markdown?: string },
  ) =>
    apiFetch<ChangeProposal>(`/api/proposals/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listTokens: () => apiFetch<{ tokens: PatMetadata[] }>('/api/admin/tokens'),
  createToken: (body: {
    label: string;
    subject?: string;
    scopes: string[];
    workspaces: string[];
    task_policy_id?: string;
  }) =>
    apiFetch<{ id: string; token: string; prefix: string }>('/api/admin/tokens', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeToken: (id: string) =>
    apiFetch<{ revoked: boolean }>(`/api/admin/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listOAuthClients: () =>
    apiFetch<{ clients: OAuthClientMetadata[]; endpoints: OAuthEndpoints }>('/api/admin/oauth-clients'),
  createOAuthClient: (body: { client_name: string; redirect_uris: string[] }) =>
    apiFetch<{ client: OAuthClientMetadata; client_secret: string; endpoints: OAuthEndpoints }>(
      '/api/admin/oauth-clients',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  deleteOAuthClient: (clientId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/admin/oauth-clients/${encodeURIComponent(clientId)}`, {
      method: 'DELETE',
    }),
  getConnectRelay: () => apiFetch<ConnectRelaySetting>('/api/admin/connect-relay'),
  setConnectRelay: (mode: 'allow' | 'deny') =>
    apiFetch<ConnectRelaySetting & { revoked_refresh_tokens: number }>('/api/admin/connect-relay', {
      method: 'PUT',
      body: JSON.stringify({ mode }),
    }),
  listUsers: () => apiFetch<{ users: DistralUser[] }>('/api/admin/users'),
  inviteUser: (body: { email: string; role: UserRole; display_name?: string; grants?: WorkspaceGrant[] }) =>
    apiFetch<{ user: DistralUser }>('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (
    id: string,
    body: { role?: UserRole; status?: 'active' | 'deactivated'; display_name?: string; grants?: WorkspaceGrant[] },
  ) =>
    apiFetch<{ user: DistralUser }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  rebuildIndex: () =>
    apiFetch<{ indexedPages: number; indexedRaw: number }>('/api/admin/rebuild-index', {
      method: 'POST',
    }),
  listRaw: () => apiFetch<{ files: string[] }>('/api/raw/list'),
  readRaw: (rawPath: string) =>
    apiFetch<RawCaptureResponse>(`/api/raw?path=${encodeURIComponent(rawPath)}`),
  listComments: (pagePath: string) =>
    apiFetch<{ comments: PageComment[] }>(`/api/comments?path=${encodeURIComponent(pagePath)}`),
  createComment: (body: {
    page_path: string;
    section_heading?: string;
    quote_text?: string;
    body: string;
    suggested_markdown?: string;
  }) =>
    apiFetch<{ comment: PageComment }>('/api/comments', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  resolveComment: (
    id: string,
    body: { action: 'resolve' | 'reopen' | 'merge'; expected_revision?: string },
  ) =>
    apiFetch<{ comment: PageComment; committed_revision?: string }>(
      `/api/comments/${encodeURIComponent(id)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  deleteComment: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/comments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  analyzeImport: (body: {
    workspace: string;
    documents: Array<{ filename: string; content: string; format?: 'auto' | 'markdown' | 'html' }>;
  }) =>
    apiFetch<{ items: AnalyzedImportItem[] }>('/api/import/analyze', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  executeImport: (body: { workspace: string; items: ImportExecuteItem[] }) =>
    apiFetch<ImportExecuteResult>('/api/import/execute', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
