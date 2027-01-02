import { withBase } from './ui/base-path';

export type AutoSyncMode = 'off' | 'propose' | 'direct_when_in_scope';

export interface AuthMeResponse {
  authenticated: boolean;
  /** True on public read-only preview deployments (demo.distral.app). */
  read_only_demo?: boolean;
  auth_mode: 'local' | 'oidc';
  /** True when the server shows public pages without sign-in, at /public. */
  public_docs?: boolean;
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
  /** How they sign in, on a server without a sign-in provider. */
  sign_in?: 'built_in' | 'password' | 'temporary_password' | 'none';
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

export type PageVisibility = 'private' | 'public';

/** One operation of an OpenAPI file under docs/. */
export interface OpenApiRef {
  spec_source: string;
  operation_id?: string;
  method?: string;
  path?: string;
}

export interface DevDocsMetadata extends Partial<OpenApiRef> {
  section?: string;
  version?: string;
  llms_include?: boolean;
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
  code_paths?: string[];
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
  visibility?: PageVisibility;
  dev_docs?: DevDocsMetadata;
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
  /** True when the page has more versions than `recent_revisions` lists. */
  recent_revisions_truncated?: boolean;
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
  outcome: 'committed' | 'rejected' | 'conflict' | 'staged' | 'read';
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
  /** What approving does, beyond the text in the diff. */
  payload?: {
    operation: string;
    code_paths?: string[];
    properties?: Record<string, PropertyValue>;
    relations?: Array<{ rel: string; to: string }>;
  };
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
  /** The thread this replies to; null for the comment that starts a thread. */
  parent_id: string | null;
  /** Set when the thread discusses a proposed change rather than the page. */
  proposal_id?: string | null;
  page_path: string;
  workspace: string;
  section_heading: string | null;
  quote_text: string | null;
  body: string;
  suggested_markdown: string | null;
  author: string;
  /** Display name of the author (or of the person whose agent wrote it). */
  author_name: string;
  author_type: 'human' | 'agent';
  /** The app an agent comment came from, e.g. "Claude Code". */
  author_client_name: string | null;
  status: 'open' | 'resolved' | 'merged';
  created_at: string;
  edited_at: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  merged_revision: string | null;
}

/** Someone asked to review, or who proposed, a change. */
export interface ReviewParticipant {
  recipient: string;
  kind: 'person' | 'agent';
  handle: string | null;
  name: string;
}

export interface ProposalReview {
  proposal_id: string;
  /** Approving it changes what anyone on the internet can read. Only an admin may. */
  publishes?: boolean;
  author: (ReviewParticipant & { on_behalf_of: string | null }) | null;
  reviewers: Array<ReviewParticipant & { requested_at: string }>;
  threads: CommentThread[];
}

/** A thread: the comment that starts it with its replies, oldest first. */
export interface CommentThread extends PageComment {
  replies: PageComment[];
}

/** Someone who can be @mentioned in a comment. */
export interface MentionTarget {
  kind: 'person' | 'agent';
  handle: string;
  name: string;
}

export type WebhookKind = 'webhook' | 'slack';
export interface WebhookInfo {
  id: string;
  name: string;
  kind: WebhookKind;
  url_hint: string;
  events: string[];
  workspaces: string[];
  enabled: boolean;
  created_by: string;
  created_at: string;
  last_status: 'pending' | 'sent' | 'failed' | null;
  last_error: string | null;
  last_delivery_at: string | null;
  failures_in_a_row: number;
}
export interface WebhookDeliveryInfo {
  id: string;
  webhook_id: string;
  event_id: string;
  event_type: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  next_attempt_at: string;
  response_status: number | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export type EmailMode = 'instant' | 'digest' | 'off';
export type EmailCategory = 'direct' | 'reviews' | 'watching';
export interface EmailSettings {
  email_enabled: boolean;
  transport: string;
  email: string | null;
  prefs: Record<EmailCategory, EmailMode>;
  digest_hour_utc: number;
}

export interface AppNotification {
  id: string;
  kind:
    | 'mention'
    | 'reply'
    | 'thread_resolved'
    | 'page_comment'
    | 'page_updated'
    | 'review_requested'
    | 'proposal_created'
    | 'proposal_resolved'
    | 'proposal_comment';
  actor: string;
  actor_name: string;
  actor_type: 'human' | 'agent';
  actor_client_name: string | null;
  workspace: string;
  page_path: string | null;
  comment_id: string | null;
  thread_id: string | null;
  proposal_id: string | null;
  excerpt: string;
  created_at: string;
  read_at: string | null;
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
  /** Page templates from extensions that are switched on. */
  extension_templates?: ExtensionPageTemplate[];
}

export interface ExtensionPageTemplate {
  id: string;
  extension_id: string;
  title: string;
  description?: string;
  page_type: string;
  workspaces: string[];
  markdown: string;
}

export interface OntologyQueryRequest {
  workspace?: string;
  page_type?: string;
  status?: string;
  verification_status?: string;
  where?: Array<{ property: string; op: 'contains' | 'exists' | 'eq'; value?: PropertyValue }>;
  group_by?: string;
  sort_by?: string;
  sort_dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface OntologyQueryRow {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  page_type: string;
  status: string;
  tags: string[];
  properties: Record<string, PropertyValue>;
  verification_status: string;
  updated_at: string;
}

export interface OntologyQueryResponse {
  total: number;
  items: OntologyQueryRow[];
  groups?: Array<{ value: string; count: number }>;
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

export type ExtensionPermissionKey =
  | 'pages:read'
  | 'pages:propose'
  | 'pages:write'
  | 'events:metadata'
  | 'events:content'
  | 'import:files';

export interface ExtensionContributionInfo {
  kind: 'templates' | 'ontology' | 'prompts' | 'mcp_tools' | 'importers' | 'event_handlers' | 'blocks';
  name: string;
  title: string;
  active: boolean;
  missing_permissions: ExtensionPermissionKey[];
  listed_as?: string;
}

export interface InstalledExtension {
  id: string;
  name: string;
  version: string;
  description: string;
  publisher: { name: string; url?: string; email?: string };
  homepage: string | null;
  license: string | null;
  source: 'directory' | 'admin';
  source_path: string | null;
  enabled: boolean;
  workspaces: string[];
  requested_permissions: ExtensionPermissionKey[];
  granted_permissions: ExtensionPermissionKey[];
  runtime_host: string | null;
  has_signing_secret: boolean;
  contributions: ExtensionContributionInfo[];
  installed_at: string;
  updated_at: string;
  enabled_at: string | null;
  enabled_by: string | null;
}

export interface ExtensionDeliveryInfo {
  id: string;
  handler: string;
  event_id: string;
  event_type: string;
  status: 'pending' | 'delivered' | 'failed' | 'skipped';
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  last_status: number | null;
  created_at: string;
  delivered_at: string | null;
}

export interface ExtensionDeliveries {
  deliveries: ExtensionDeliveryInfo[];
  counts: Record<ExtensionDeliveryInfo['status'], number>;
}

export interface ExtensionsOverview {
  api_version: string;
  extensions_dir: string;
  extensions: InstalledExtension[];
  problems: Array<{ file: string; issues: Array<{ path: string; message: string }> }>;
  permissions: Array<{ key: ExtensionPermissionKey; description: string }>;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  readonly retryAfter?: number;

  constructor(
    status: number,
    payload: { code?: string; message?: string; details?: Record<string, unknown>; retryAfter?: number },
  ) {
    super(payload.message || `Request failed (${status})`);
    this.code = payload.code || 'API_ERROR';
    this.status = status;
    this.details = payload.details;
    this.retryAfter = payload.retryAfter;
  }
}

/** One extension listed in a directory an admin can browse. */
export interface ExtensionDirectoryEntryInfo {
  id: string;
  name: string;
  description: string;
  publisher: { name: string; url?: string };
  version: string;
  manifest_url: string;
  homepage?: string;
  permissions: ExtensionPermissionKey[];
  kinds: string[];
  installed_version: string | null;
}

export interface ExtensionDirectoryListing {
  url: string;
  name: string | null;
  entries: ExtensionDirectoryEntryInfo[];
  error: string | null;
}

/** An editor block from an installed extension, shown in a sandboxed frame. */
export interface ExtensionBlockInfo {
  /** Fence info string, `ext:<extension id>/<block name>`. */
  info: string;
  extension_id: string;
  extension_name: string;
  name: string;
  title: string;
  description?: string;
  url: string;
  default_height: number;
  initial_source: string;
  editable: boolean;
  workspaces: string[];
}

/** One tool an export can come from, as the server lists them. */
export interface ImportSourceInfo {
  id: string;
  label: string;
  hint: string;
  /** Set for importers that an installed extension adds. */
  extension_id?: string;
  /** Workspaces an extension importer may be used in; `*` means all. */
  workspaces?: string[];
}

export interface ImportIssue {
  kind: 'skipped' | 'warning' | 'info';
  sourcePath?: string;
  message: string;
}

export interface ImportReport {
  source: string;
  sourceLabel: string;
  workspace: string;
  pages: number;
  images: number;
  linksRewritten: number;
  linksUnresolved: number;
  filesSkipped: number;
  issues: ImportIssue[];
}

export interface ImportSession {
  id: string;
  state: 'fetching' | 'uploading' | 'uploaded' | 'planned' | 'running' | 'done' | 'failed' | 'interrupted';
  workspace: string;
  source: string;
  folder: string | null;
  filename: string;
  size: number;
  received: number;
  chunk_size: number;
  report: ImportReport | null;
  progress: { done: number; total: number; current: string | null };
  created: string[];
  run_issues: ImportIssue[];
  error: string | null;
}

export interface ImportPlanPage {
  path: string;
  title: string;
  source_path: string;
  images: number;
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
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (res.ok) throw new ApiError(res.status, { message: 'Invalid JSON response' });
    }
  }
  if (!res.ok) {
    const rawRetry = res.headers.get('retry-after')?.trim();
    const retryAfter = rawRetry && /^\d+$/.test(rawRetry) ? Number(rawRetry) : undefined;
    throw new ApiError(res.status, {
      code:
        typeof json.code === 'string'
          ? json.code
          : typeof json.error === 'string'
            ? json.error
            : undefined,
      message: typeof json.message === 'string' ? json.message : undefined,
      details:
        typeof json.details === 'object' && json.details
          ? (json.details as Record<string, unknown>)
          : undefined,
      retryAfter,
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

export type ReconciliationClaimState =
  | 'proposed'
  | 'verified'
  | 'disputed'
  | 'superseded'
  | 'obsolete'
  | 'unknown';

export type ReconciliationConflictState =
  | 'open'
  | 'under_review'
  | 'resolved'
  | 'dismissed'
  | 'reopened';

export interface ReconciliationEntity {
  id: string;
  workspace: string;
  entity_type: string;
  canonical_name: string;
  external_key: string | null;
  description: string;
  wiki_page_path: string | null;
  metadata: Record<string, unknown>;
  status: string;
  merged_into_entity_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ReconciliationClaim {
  id: string;
  workspace: string;
  entity_id: string;
  predicate: string;
  predicate_category: string;
  cardinality: 'single_valued' | 'multi_valued';
  value: unknown;
  value_hash: string;
  scope_key: string;
  scope: Record<string, string>;
  state: ReconciliationClaimState;
  valid_from: string | null;
  valid_until: string | null;
  recorded_at: string;
  superseded_at: string | null;
  superseded_by_claim_id: string | null;
  human_locked: boolean;
  locked_by: string | null;
  locked_at: string | null;
  lock_reason: string | null;
  verified_by: string | null;
  verified_at: string | null;
  version: number;
  updated_at: string;
}

export interface ReconciliationConflict {
  id: string;
  workspace: string;
  conflict_kind: 'contradiction' | 'ambiguous_entity' | 'human_lock_blocked' | 'temporal_overlap';
  entity_id: string | null;
  predicate: string | null;
  scope_key: string | null;
  claim_ids: string[];
  candidate_entity_ids: string[];
  status: ReconciliationConflictState;
  policy_id: string | null;
  proposal_id: string | null;
  resolution_summary: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReconciliationEvidenceDimensions {
  authority: 'authoritative' | 'high' | 'medium' | 'low';
  directness: 'direct' | 'indirect' | 'inferred';
  recency: { bucket: 'fresh' | 'aging' | 'stale'; age_days: number | null };
  corroboration: { independent_lineages: number; distinct_actors: number; distinct_clients: number };
  integrity: { status: 'verified_hash' | 'signed' | 'unverified'; has_external_ref: boolean };
}

export interface ReconciliationEvidenceItem {
  evidence: {
    id: string;
    workspace: string;
    observation_id: string | null;
    derived_from_evidence_id: string | null;
    root_source_hash: string;
    origin_kind: 'primary' | 'secondary' | 'derived' | 'agent_restatement';
    evidence_kind: string;
    excerpt: string;
    actor: string;
    subject: string;
    client: string;
    occurred_at: string | null;
    recorded_at: string;
    integrity_status: 'verified_hash' | 'signed' | 'unverified';
  };
  stance: 'supports' | 'contradicts' | 'contextualizes';
  linked_at: string;
  dimensions: ReconciliationEvidenceDimensions;
}

export interface SupersessionLinkSummary {
  claim_id: string;
  value: unknown;
  state: ReconciliationClaimState;
  valid_from: string | null;
  valid_until: string | null;
  superseded_at: string | null;
  policy_id: string | null;
  reason: string | null;
}

export interface ExplainClaimResponse {
  claim: ReconciliationClaim;
  entity: ReconciliationEntity;
  entity_aliases: Array<{ id: string; alias: string; alias_kind: string }>;
  summary: string;
  evidence_profile: {
    supporting_total: number;
    supporting_independent_lineages: number;
    supporting_distinct_actors: number;
    supporting_distinct_clients: number;
    contradicting_total: number;
    contradicting_independent_lineages: number;
    contextualizing_total: number;
    highest_supporting_authority: 'authoritative' | 'high' | 'medium' | 'low' | null;
    has_direct_authoritative_support: boolean;
    has_echo_chamber_warning: boolean;
    items: ReconciliationEvidenceItem[];
  };
  supersession_chain: {
    previous_claims: SupersessionLinkSummary[];
    superseded_by: SupersessionLinkSummary | null;
  };
  policies_applied: Array<{
    seq: number;
    event_type: string;
    policy_id: string;
    from_state: string | null;
    to_state: string | null;
    actor: string;
    recorded_at: string;
  }>;
  human_governance: {
    human_locked: boolean;
    locked_by: string | null;
    locked_at: string | null;
    lock_reason: string | null;
    verified_by: string | null;
    verified_at: string | null;
    human_approved: boolean;
  };
  uncertainties: {
    open_conflicts: ReconciliationConflict[];
    warnings: string[];
  };
}

export interface ProjectionOutcomeResponse {
  entity_id: string;
  workspace: string;
  wiki_page_path: string | null;
  action: 'created' | 'updated' | 'unchanged' | 'skipped_unlinked' | 'skipped_missing_page';
  commit_sha: string | null;
  reason?: string;
}

export interface FollowUpTicketDraft {
  title: string;
  priority?: 'urgent' | 'high' | 'medium' | 'low';
  owner?: string;
  tracker?: 'linear' | 'jira' | 'github' | 'other';
  acceptance_criteria?: string;
}

export interface CaptureBrainstormResponse {
  action_taken: 'created' | 'updated' | 'proposed';
  page_path: string;
  page_id?: string;
  revision?: string;
  proposal_id?: string;
  routed_from?: 'explicit' | 'topic_router';
  decision_count: number;
  ticket_count: number;
  follow_up_tickets: FollowUpTicketDraft[];
  voice_confirmation: string;
}

export interface ExtractedActionItem {
  title: string;
  priority: 'urgent' | 'high' | 'medium' | 'low';
  owner: string | null;
  tracker: 'linear' | 'jira' | 'github' | 'other';
  acceptance_criteria: string | null;
  source: 'table' | 'checkbox' | 'open_question';
}

export interface PageActionsResponse {
  page_path: string;
  page_id: string;
  title: string;
  revision: string;
  total: number;
  actions: ExtractedActionItem[];
}

export const api = {
  me: () => apiFetch<AuthMeResponse>('/api/auth/me'),
  setup: (body: { username: string; password: string; token?: string }) =>
    apiFetch<{ authenticated: boolean }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { username?: string; password?: string; new_password?: string; pat?: string }) =>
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
  /** The pages under wiki/, and under docs/ as `docs`. */
  tree: () => apiFetch<{ root_path: string; pages: PageTreeNode[]; docs?: PageTreeNode[]; total_pages: number }>('/api/tree'),
  search: (q: string, opts?: { workspace?: string; include_raw?: boolean }) => {
    const params = new URLSearchParams({ q });
    if (opts?.workspace) params.set('workspace', opts.workspace);
    if (opts?.include_raw) params.set('include_raw', 'true');
    return apiFetch<{ hits: SearchHit[]; total: number; corrected_query?: string }>(`/api/search?${params.toString()}`);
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
    code_paths?: string[];
    content_markdown: string;
    change_summary?: string;
    properties?: Record<string, PropertyValue>;
    relations?: Array<{ rel: string; to: string }>;
    review_interval_days?: number;
    visibility?: PageVisibility;
    dev_docs?: DevDocsMetadata;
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
    code_paths?: string[];
    content_markdown: string;
    change_summary?: string;
    properties?: Record<string, PropertyValue>;
    relations?: Array<{ rel: string; to: string }>;
    review_interval_days?: number | null;
    visibility?: PageVisibility;
    dev_docs?: DevDocsMetadata | null;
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
  queryOntology: (query: OntologyQueryRequest) =>
    apiFetch<OntologyQueryResponse>('/api/ontology/query', { method: 'POST', body: JSON.stringify(query) }),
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
  /** A page as it was at one of its versions. */
  pageVersion: (pagePath: string, revision: string) =>
    apiFetch<{ page_path: string; revision: string; frontmatter: PageFrontmatter; content_markdown: string }>(
      `/api/page/version?path=${encodeURIComponent(pagePath)}&revision=${encodeURIComponent(revision)}`,
    ),
  /** Makes an old version of a page its newest one. */
  restorePageVersion: (body: { page_path: string; revision: string; expected_revision?: string }) =>
    apiFetch<{ page_path: string; revision: string }>('/api/page/restore-version', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getRevision: (sha: string) =>
    apiFetch<{ mode: 'detail'; revision: RevisionDetail; audit_records: AuditRecord[] }>(
      `/api/revisions/${encodeURIComponent(sha)}`,
    ),
  activity: (limit = 40, options?: { includeReads?: boolean; offset?: number }) =>
    apiFetch<{ entries: AuditRecord[]; has_more?: boolean }>(
      `/api/activity?limit=${limit}${options?.includeReads ? '&include_reads=1' : ''}${options?.offset ? `&offset=${options.offset}` : ''}`,
    ),
  proposals: (status?: string) =>
    apiFetch<{ proposals: ChangeProposal[] }>(
      status ? `/api/proposals?status=${encodeURIComponent(status)}` : '/api/proposals',
    ),
  resolveProposal: (
    id: string,
    body: {
      action: 'approve' | 'reject';
      resolution_note?: string;
      override_markdown?: string;
      /** The text chosen for each clash, and the page revision the choices were made against. */
      clash_texts?: string[];
      clash_revision?: string;
    },
  ) =>
    apiFetch<ChangeProposal>(`/api/proposals/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  proposalReview: (id: string) => apiFetch<ProposalReview>(`/api/proposals/${encodeURIComponent(id)}/review`),
  requestReviewers: (id: string, handles: string[]) =>
    apiFetch<ProposalReview & { added: string[]; unknown: string[]; cannot_read: string[] }>(
      `/api/proposals/${encodeURIComponent(id)}/reviewers`,
      { method: 'POST', body: JSON.stringify({ handles }) },
    ),
  removeReviewer: (id: string, recipient: string) =>
    apiFetch<ProposalReview>(`/api/proposals/${encodeURIComponent(id)}/reviewers`, {
      method: 'DELETE',
      body: JSON.stringify({ recipient }),
    }),
  listTokens: () => apiFetch<{ tokens: PatMetadata[] }>('/api/admin/tokens'),
  createToken: (body: {
    label: string;
    subject?: string;
    scopes: string[];
    /** Left out: as far as the person making it can reach. */
    workspaces?: string[];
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
  listWebhooks: () =>
    apiFetch<{ webhooks: WebhookInfo[]; event_types: string[]; allow_private_networks: boolean }>('/api/admin/webhooks'),
  createWebhook: (body: { name: string; kind: WebhookKind; url: string; events: string[]; workspaces: string[] }) =>
    apiFetch<{ webhook: WebhookInfo; signing_secret?: string }>('/api/admin/webhooks', { method: 'POST', body: JSON.stringify(body) }),
  updateWebhook: (id: string, body: { name?: string; url?: string; events?: string[]; workspaces?: string[]; enabled?: boolean }) =>
    apiFetch<{ webhook: WebhookInfo }>(`/api/admin/webhooks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteWebhook: (id: string) => apiFetch<{ deleted: boolean }>(`/api/admin/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testWebhook: (id: string) =>
    apiFetch<{ delivery: WebhookDeliveryInfo }>(`/api/admin/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  rotateWebhookSecret: (id: string) =>
    apiFetch<{ signing_secret: string }>(`/api/admin/webhooks/${encodeURIComponent(id)}/rotate-secret`, { method: 'POST' }),
  webhookDeliveries: (id: string) =>
    apiFetch<{ deliveries: WebhookDeliveryInfo[] }>(`/api/admin/webhooks/${encodeURIComponent(id)}/deliveries`),
  redeliverWebhook: (id: string, deliveryId: string) =>
    apiFetch<{ delivery: WebhookDeliveryInfo }>(
      `/api/admin/webhooks/${encodeURIComponent(id)}/deliveries/${encodeURIComponent(deliveryId)}/redeliver`,
      { method: 'POST' },
    ),
  setConnectRelay: (mode: 'allow' | 'deny') =>
    apiFetch<ConnectRelaySetting & { revoked_refresh_tokens: number }>('/api/admin/connect-relay', {
      method: 'PUT',
      body: JSON.stringify({ mode }),
    }),
  /** Whether this server lets owners choose a role and spaces for each person. Community doesn't. */
  choosesRoles: async () => {
    const res = await apiFetch<{ features: Array<{ key: string; enabled: boolean }> }>('/api/features');
    return res.features.some((f) => f.key === 'member_roles' && f.enabled);
  },
  listUsers: () => apiFetch<{ users: DistralUser[]; added_by: 'email' | 'password'; emails_invites?: boolean }>('/api/admin/users'),
  listExtensions: () => apiFetch<ExtensionsOverview>('/api/admin/extensions'),
  extensionDirectories: () =>
    apiFetch<{ directories: ExtensionDirectoryListing[] }>('/api/admin/extensions/directory'),
  addExtensionFromUrl: (manifestUrl: string) =>
    apiFetch<{ extension: InstalledExtension }>('/api/admin/extensions/from-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ manifest_url: manifestUrl }),
    }),
  extensionBlocks: () => apiFetch<{ blocks: ExtensionBlockInfo[] }>('/api/extensions/blocks'),
  reloadExtensions: () => apiFetch<ExtensionsOverview>('/api/admin/extensions/reload', { method: 'POST' }),
  installExtension: (manifest: unknown) =>
    apiFetch<{ extension: InstalledExtension }>('/api/admin/extensions', {
      method: 'POST',
      body: JSON.stringify({ manifest }),
    }),
  enableExtension: (id: string, body: { permissions: ExtensionPermissionKey[]; workspaces: string[] }) =>
    apiFetch<{ extension: InstalledExtension; signing_secret: string | null }>(
      `/api/admin/extensions/${encodeURIComponent(id)}/enable`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  disableExtension: (id: string) =>
    apiFetch<{ extension: InstalledExtension }>(`/api/admin/extensions/${encodeURIComponent(id)}/disable`, {
      method: 'POST',
    }),
  rotateExtensionSecret: (id: string) =>
    apiFetch<{ signing_secret: string }>(`/api/admin/extensions/${encodeURIComponent(id)}/rotate-secret`, {
      method: 'POST',
    }),
  listExtensionDeliveries: (id: string) =>
    apiFetch<ExtensionDeliveries>(`/api/admin/extensions/${encodeURIComponent(id)}/deliveries`),
  retryExtensionDelivery: (deliveryId: string) =>
    apiFetch<{ delivery: ExtensionDeliveryInfo }>(
      `/api/admin/extensions/deliveries/${encodeURIComponent(deliveryId)}/retry`,
      { method: 'POST' },
    ),
  removeExtension: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/admin/extensions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** `emailed`: the sign-in provider sent them the link itself. */
  inviteUser: (body: { email: string; role?: UserRole; display_name?: string; grants?: WorkspaceGrant[] }) =>
    apiFetch<{ user: DistralUser; emailed: boolean }>('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  /** Without a sign-in provider: add someone with a username and a first password, which they replace. */
  addMember: (body: { username: string; password: string; display_name?: string; role?: UserRole; grants?: WorkspaceGrant[] }) =>
    apiFetch<{ user: DistralUser }>('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  resetMemberPassword: (id: string, password: string) =>
    apiFetch<{ user: DistralUser }>(`/api/admin/users/${encodeURIComponent(id)}/password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  updateUser: (
    id: string,
    body: { role?: UserRole; status?: 'active' | 'deactivated'; display_name?: string; grants?: WorkspaceGrant[] },
  ) =>
    apiFetch<{ user: DistralUser; rejoin?: boolean; emailed?: boolean; notice?: string }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  cancelInvite: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  repeatInvite: (id: string, resend = false) =>
    apiFetch<{ user: DistralUser; emailed: boolean }>(`/api/admin/users/${encodeURIComponent(id)}/invite`, {
      method: 'POST',
      body: JSON.stringify({ resend }),
    }),
  rebuildIndex: () =>
    apiFetch<{ indexedPages: number; indexedRaw: number }>('/api/admin/rebuild-index', {
      method: 'POST',
    }),
  listRaw: () => apiFetch<{ files: string[] }>('/api/raw/list'),
  readRaw: (rawPath: string) =>
    apiFetch<RawCaptureResponse>(`/api/raw?path=${encodeURIComponent(rawPath)}`),
  listComments: (pagePath: string) =>
    apiFetch<{ comments: CommentThread[] }>(`/api/comments?path=${encodeURIComponent(pagePath)}`),
  createComment: (body: {
    page_path?: string;
    parent_id?: string;
    proposal_id?: string;
    section_heading?: string;
    quote_text?: string;
    body: string;
    suggested_markdown?: string;
  }) =>
    apiFetch<{ comment: PageComment }>('/api/comments', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getWatch: (pagePath: string) =>
    apiFetch<{ page_path: string; watching: boolean; reason: string | null; watchers: number }>(
      `/api/watch?path=${encodeURIComponent(pagePath)}`,
    ),
  setWatch: (pagePath: string, watching: boolean) =>
    apiFetch<{ page_path: string; watching: boolean; reason: string | null; watchers: number }>('/api/watch', {
      method: 'PUT',
      body: JSON.stringify({ page_path: pagePath, watching }),
    }),
  watchedActivity: (limit = 40, offset = 0) =>
    apiFetch<{ entries: AuditRecord[]; has_more?: boolean }>(
      `/api/activity?watching=1&limit=${limit}${offset ? `&offset=${offset}` : ''}`,
    ),
  listPeople: (workspace?: string) =>
    apiFetch<{ people: MentionTarget[] }>(
      `/api/people${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ''}`,
    ),
  /** Names for recorded sign-ins. Ones that belong to nobody on this server are left out. */
  personNames: (ids: string[]) =>
    apiFetch<{ names: Record<string, string> }>(`/api/people/names?${ids.map((id) => `id=${encodeURIComponent(id)}`).join('&')}`),
  listNotifications: (opts: { unread?: boolean; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.unread) qs.set('unread', '1');
    if (opts.limit) qs.set('limit', String(opts.limit));
    const q = qs.toString();
    return apiFetch<{ notifications: AppNotification[]; unread_count: number }>(`/api/notifications${q ? `?${q}` : ''}`);
  },
  unreadNotificationCount: () => apiFetch<{ unread_count: number }>('/api/notifications/unread-count'),
  markNotificationsRead: (body: { ids?: string[]; all?: boolean }) =>
    apiFetch<{ marked: number; unread_count: number }>('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getEmailSettings: () => apiFetch<EmailSettings>('/api/notifications/preferences'),
  setEmailPrefs: (prefs: Partial<Record<EmailCategory, EmailMode>>) =>
    apiFetch<EmailSettings>('/api/notifications/preferences', { method: 'PUT', body: JSON.stringify(prefs) }),
  sendTestEmail: () =>
    apiFetch<{ sent: boolean; to: string; transport: string }>('/api/notifications/test-email', { method: 'POST' }),
  editComment: (id: string, body: { body?: string; suggested_markdown?: string }) =>
    apiFetch<{ comment: PageComment }>(`/api/comments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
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
  importSources: () =>
    apiFetch<{ sources: ImportSourceInfo[]; max_bytes: number; chunk_bytes: number }>('/api/import/sources'),
  createImportSession: (body: { workspace: string; filename: string; size: number; source?: string; folder?: string }) =>
    apiFetch<ImportSession>('/api/import/sessions', { method: 'POST', body: JSON.stringify(body) }),
  /** Fetches pages from Notion or Confluence with the person's token; the server uses it for this fetch only. */
  fetchImportFromApi: (
    body:
      | { provider: 'notion'; workspace: string; folder?: string; token: string }
      | { provider: 'confluence'; workspace: string; folder?: string; token: string; site_url: string; email: string; space_key: string },
  ) => apiFetch<ImportSession>('/api/import/fetch', { method: 'POST', body: JSON.stringify(body) }),
  uploadImportPart: (id: string, offset: number, part: Blob) =>
    apiFetch<ImportSession>(`/api/import/sessions/${encodeURIComponent(id)}/upload?offset=${offset}`, {
      method: 'PUT',
      body: part,
      headers: { 'content-type': 'application/octet-stream' },
    }),
  planImportSession: (id: string) =>
    apiFetch<{ session: ImportSession; pages: ImportPlanPage[] }>(`/api/import/sessions/${encodeURIComponent(id)}/plan`, {
      method: 'POST',
    }),
  runImportSession: (id: string) =>
    apiFetch<ImportSession>(`/api/import/sessions/${encodeURIComponent(id)}/run`, { method: 'POST' }),
  getImportSession: (id: string) => apiFetch<ImportSession>(`/api/import/sessions/${encodeURIComponent(id)}`),
  cancelImportSession: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/import/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listReconciliationEntities: (params?: { workspace?: string; q?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.workspace) qs.set('workspace', params.workspace);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return apiFetch<{
      entities: ReconciliationEntity[];
      aliases_by_entity_id: Record<string, string[]>;
      total: number;
    }>(`/api/reconciliation/entities${q ? `?${q}` : ''}`);
  },
  getReconciliationEntity: (entityId: string, workspace?: string) => {
    const qs = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
    return apiFetch<Record<string, unknown>>(
      `/api/reconciliation/entities/${encodeURIComponent(entityId)}${qs}`,
    );
  },
  listReconciliationClaims: (params?: {
    workspace?: string;
    entity_id?: string;
    state?: ReconciliationClaimState;
    include_superseded?: boolean;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.workspace) qs.set('workspace', params.workspace);
    if (params?.entity_id) qs.set('entity_id', params.entity_id);
    if (params?.state) qs.set('state', params.state);
    if (params?.include_superseded) qs.set('include_superseded', 'true');
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return apiFetch<{ claims: ReconciliationClaim[]; total: number }>(
      `/api/reconciliation/claims${q ? `?${q}` : ''}`,
    );
  },
  explainReconciliationClaim: (claimId: string, workspace?: string) => {
    const qs = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
    return apiFetch<ExplainClaimResponse>(
      `/api/reconciliation/claims/${encodeURIComponent(claimId)}/explain${qs}`,
    );
  },
  listReconciliationConflicts: (params?: {
    workspace?: string;
    status?: ReconciliationConflictState;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.workspace) qs.set('workspace', params.workspace);
    if (params?.status) qs.set('status', params.status);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return apiFetch<{ conflicts: ReconciliationConflict[]; total: number }>(
      `/api/reconciliation/conflicts${q ? `?${q}` : ''}`,
    );
  },
  verifyReconciliationClaim: (
    claimId: string,
    body: {
      workspace?: string;
      expected_version: number;
      note?: string;
      supersede_competitors?: boolean;
    },
  ) =>
    apiFetch<{
      claim: ReconciliationClaim;
      superseded_claim_ids: string[];
      resolved_conflict_ids: string[];
    }>(`/api/reconciliation/claims/${encodeURIComponent(claimId)}/verify`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  lockReconciliationClaim: (
    claimId: string,
    body: { workspace?: string; expected_version: number; reason?: string },
  ) =>
    apiFetch<{ claim: ReconciliationClaim }>(
      `/api/reconciliation/claims/${encodeURIComponent(claimId)}/lock`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  unlockReconciliationClaim: (
    claimId: string,
    body: { workspace?: string; expected_version: number },
  ) =>
    apiFetch<{ claim: ReconciliationClaim }>(
      `/api/reconciliation/claims/${encodeURIComponent(claimId)}/unlock`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  rejectReconciliationClaim: (
    claimId: string,
    body: { workspace?: string; expected_version: number; reason: string },
  ) =>
    apiFetch<{ claim: ReconciliationClaim }>(
      `/api/reconciliation/claims/${encodeURIComponent(claimId)}/reject`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  resolveReconciliationConflict: (
    conflictId: string,
    body: {
      workspace?: string;
      action: 'resolve' | 'dismiss';
      winning_claim_id?: string;
      resolution_summary: string;
    },
  ) =>
    apiFetch<{
      conflict: ReconciliationConflict;
      winning_claim: ReconciliationClaim | null;
      superseded_claim_ids: string[];
    }>(`/api/reconciliation/conflicts/${encodeURIComponent(conflictId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  linkReconciliationEntityWiki: (
    entityId: string,
    body: { workspace?: string; expected_version: number; wiki_page_path: string | null },
  ) =>
    apiFetch<{ entity: ReconciliationEntity }>(
      `/api/reconciliation/entities/${encodeURIComponent(entityId)}/wiki-link`,
      { method: 'PUT', body: JSON.stringify(body) },
    ),
  projectReconciliationEntity: (body: {
    workspace?: string;
    entity_id?: string;
    rebuild?: boolean;
    allow_auto_create?: boolean;
  }) =>
    apiFetch<{ outcome?: ProjectionOutcomeResponse }>('/api/reconciliation/project', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getSyncPolicy: () =>
    apiFetch<{ auto_sync_mode: AutoSyncMode; mapped_pages: number; total_pages: number }>(
      '/api/sync/policy',
    ),
  updateSyncPolicy: (auto_sync_mode: AutoSyncMode) =>
    apiFetch<{ auto_sync_mode: AutoSyncMode }>('/api/admin/sync-policy', {
      method: 'PUT',
      body: JSON.stringify({ auto_sync_mode }),
    }),
  captureBrainstorm: (body: {
    topic: string;
    summary: string;
    workspace?: string;
    page_path?: string;
    mode?: 'auto' | 'create' | 'propose';
    decisions?: Array<{ decision: string; rationale: string }>;
    follow_up_tickets?: FollowUpTicketDraft[];
    open_questions?: string[];
    specifics_and_numbers?: string[];
    tags?: string[];
  }) =>
    apiFetch<CaptureBrainstormResponse>('/api/brainstorm/capture', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  extractPageActions: (pagePath: string, includeOpenQuestions = false) =>
    apiFetch<PageActionsResponse>(
      `/api/page/actions?path=${encodeURIComponent(pagePath)}${includeOpenQuestions ? '&include_open_questions=true' : ''}`,
    ),
};
