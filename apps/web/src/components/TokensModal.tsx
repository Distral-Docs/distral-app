import { publicUrl } from '../ui/base-path';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  GitBranch,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import { api, ApiError, type AutoSyncMode, type PatMetadata } from '../api';
import {
  CLIENT_TAGLINES,
  FEATURED_CLIENT_IDS,
  SIMPLE_CLIENT_IDS,
  clientSetups,
  filterClientSetups,
  githubSyncSnippets,
  type ClientId,
  type GithubSyncMode,
} from '../ui/connect-clients';
import { CLIENT_BRAND_THEMES, GIT_PROVIDER_THEMES, brandStyle } from '../ui/brand-themes';
import { copyText, useNativeDialog } from '../ui/platform';
import { ClientBrandBadge, GitProviderBadge } from './BrandIcons';
import { OAuthClientsSection } from './OAuthClientsSection';
import { ConnectRelaySection } from './ConnectRelaySection';
import { WebhooksSection } from './WebhooksSection';
import { useModeCopy } from './DeveloperMode';
import { ErrorRecoveryBanner, ListViewSkeleton } from './UiStates';

type ConnectTab = 'clients' | 'git-sync' | 'tokens' | 'webhooks';
type GitProvider = 'github' | 'gitlab' | 'jenkins';

export function TokensModal({
  open,
  readOnlyDemo = false,
  isAdmin,
  onClose,
  onNotify,
}: {
  open: boolean;
  /** True on read-only live preview instances: hides PAT minter, OAuth clients, relay, git sync, and rebuild index. */
  readOnlyDemo?: boolean;
  /** Tokens, OAuth clients, the relay and webhooks are an admin's; nobody else's browser asks for them. */
  isAdmin: boolean;
  onClose: () => void;
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const copy = useModeCopy();
  const featuredIds = copy.mode === 'simple' ? SIMPLE_CLIENT_IDS : FEATURED_CLIENT_IDS;
  const [activeTab, setActiveTab] = useState<ConnectTab>('clients');
  const [tokens, setTokens] = useState<PatMetadata[]>([]);
  const [label, setLabel] = useState('claude-code');
  const [workspaces, setWorkspaces] = useState('*');
  /** Whether a token can be limited to some spaces. Not on Community, where everyone reaches them all. */
  const [choosesSpaces, setChoosesSpaces] = useState(false);
  const [writeScope, setWriteScope] = useState(true);
  const [operationalScope, setOperationalScope] = useState(false);
  const [taskPolicy, setTaskPolicy] = useState('coding-agent-docs');
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [client, setClient] = useState<ClientId>(
    copy.mode === 'simple' ? 'claude' : 'claude-code',
  );
  const [showAllClients, setShowAllClients] = useState(false);
  const [clientQuery, setClientQuery] = useState('');
  const [gitProvider, setGitProvider] = useState<GitProvider>('github');
  const [ciMode, setCiMode] = useState<GithubSyncMode>('comment');
  const [ciFormat, setCiFormat] = useState<'cli' | 'yaml'>('cli');
  const [creatingCiToken, setCreatingCiToken] = useState(false);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [autoSyncMode, setAutoSyncMode] = useState<AutoSyncMode | null>(null);
  const [syncCoverage, setSyncCoverage] = useState<{ mapped_pages: number; total_pages: number } | null>(null);
  const [savingSyncMode, setSavingSyncMode] = useState(false);
  const [rebuildInfo, setRebuildInfo] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);

  async function copyValue(value: string, key: string, message: string) {
    const ok = await copyText(value);
    setCopiedKey(ok ? key : null);
    setCopyFailed(!ok);
    if (!ok) return;
    onNotify?.(message);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
  }

  useNativeDialog(dialogRef, open, onClose);

  async function refresh() {
    setTokensLoading(true);
    try {
      const [res, chooses] = await Promise.all([api.listTokens(), api.choosesRoles()]);
      setTokens(res.tokens);
      setChoosesSpaces(chooses);
      setTokenError(null);
    } catch (err) {
      setTokens([]);
      setTokenError(
        err instanceof ApiError && err.status === 403
          ? 'Only an admin can see and create access tokens.'
          : err instanceof Error
            ? err.message
            : 'Could not load access tokens.',
      );
    } finally {
      setTokensLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      setActiveTab('clients');
      setClient(copy.mode === 'simple' ? 'claude' : 'claude-code');
      setShowAllClients(false);
      setClientQuery('');
      setShowTokenForm(false);
      setCopyFailed(false);
      setNewToken(null);
      setCopiedKey(null);
      setRebuildInfo(null);
      setOperationalScope(false);
      if (!readOnlyDemo) {
        if (isAdmin) void refresh();
        void api
          .getSyncPolicy()
          .then((res) => {
            setAutoSyncMode(res.auto_sync_mode);
            setSyncCoverage({ mapped_pages: res.mapped_pages, total_pages: res.total_pages });
          })
          .catch(() => {
            setAutoSyncMode(null);
            setSyncCoverage(null);
          });
      }
    }
  }, [open, readOnlyDemo, isAdmin, copy.mode]);

  async function handleSyncModeChange(next: AutoSyncMode) {
    const prev = autoSyncMode;
    setAutoSyncMode(next);
    setSavingSyncMode(true);
    try {
      const res = await api.updateSyncPolicy(next);
      setAutoSyncMode(res.auto_sync_mode);
      onNotify?.(`Auto-sync mode set to ${res.auto_sync_mode.replace(/_/g, ' ')}`);
    } catch (err) {
      setAutoSyncMode(prev);
      onNotify?.(
        err instanceof ApiError && err.status === 403
          ? 'Only an admin can change auto-sync policy.'
          : err instanceof Error
            ? err.message
            : 'Could not update auto-sync policy.',
      );
    } finally {
      setSavingSyncMode(false);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    const scopes = writeScope
      ? operationalScope
        ? ['knowledge:read', 'knowledge:write', 'evidence:operational']
        : ['knowledge:read', 'knowledge:write']
      : ['knowledge:read'];
    const ws = workspaces
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    let created: Awaited<ReturnType<typeof api.createToken>>;
    try {
      created = await api.createToken({
        label: label.trim(),
        scopes,
        ...(choosesSpaces ? { workspaces: ws.length > 0 ? ws : ['*'] } : {}),
        task_policy_id: taskPolicy.trim() || undefined,
      });
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Could not create the token.');
      return;
    }
    setTokenError(null);
    setNewToken(created.token);
    setShowTokenForm(false);
    setCopiedKey(null);
    await refresh();
    onNotify?.('Access token created');
  }

  async function handleCreateCiToken() {
    setCreatingCiToken(true);
    try {
      const created = await api.createToken({
        label: 'GitHub Actions · distral-sync',
        scopes: ['knowledge:read', 'knowledge:write'],
        workspaces: ['*'],
      });
      setTokenError(null);
      setNewToken(created.token);
      setCopiedKey(null);
      await refresh();
      onNotify?.('CI access token created');
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Could not create the CI token.');
    } finally {
      setCreatingCiToken(false);
    }
  }

  async function handleRevoke(id: string) {
    await api.revokeToken(id);
    await refresh();
    onNotify?.('Token revoked');
  }

  async function handleRebuild() {
    const res = await api.rebuildIndex();
    setRebuildInfo(`Rebuilt index: ${res.indexedPages} wiki pages, ${res.indexedRaw} raw captures.`);
    onNotify?.('Search index rebuilt');
  }

  const serverBaseUrl = publicUrl();
  const mcpEndpoint = `${serverBaseUrl}/mcp`;
  const githubWebhookUrl = `${serverBaseUrl}/webhooks/github`;
  const gitlabWebhookUrl = `${serverBaseUrl}/webhooks/gitlab`;
  const jenkinsEndpointUrl = `${serverBaseUrl}/api/sync/ci-event`;
  const ciSnippets = useMemo(
    () => githubSyncSnippets(mcpEndpoint, { token: newToken ?? undefined, mode: ciMode }),
    [mcpEndpoint, newToken, ciMode],
  );
  const jenkinsSnippet = `post {
  success {
    withCredentials([string(credentialsId: 'distral-pat', variable: 'DISTRAL_TOKEN')]) {
      sh '''
        curl -fsS -X POST "${jenkinsEndpointUrl}" \\
          -H "Authorization: Bearer ${newToken ?? '$DISTRAL_TOKEN'}" \\
          -H "Content-Type: application/json" \\
          -d "{\\"provider\\":\\"jenkins\\",\\"repo\\":\\"org/repo\\",\\"ci\\":{\\"pipeline_name\\":\\"$JOB_NAME\\",\\"build_number\\":\\"$BUILD_NUMBER\\",\\"status\\":\\"success\\",\\"environment\\":\\"production\\",\\"version\\":\\"$APP_VERSION\\"}}"
      '''
    }
  }
}`;

  const setups = useMemo(
    () => clientSetups(mcpEndpoint, newToken ?? undefined),
    [mcpEndpoint, newToken],
  );
  const featuredSetups = useMemo(
    () =>
      featuredIds.map((id) => setups.find((s) => s.id === id)).filter(
        (s): s is NonNullable<typeof s> => Boolean(s),
      ),
    [setups, featuredIds],
  );
  const visibleSetups = useMemo(
    () => (showAllClients || clientQuery.trim() ? filterClientSetups(setups, clientQuery) : featuredSetups),
    [showAllClients, clientQuery, setups, featuredSetups],
  );
  const setup = setups.find((s) => s.id === client) ?? setups[0]!;
  const activeTokenCount = tokens.filter((t) => !t.revoked_at).length;

  const tabs: Array<{ id: ConnectTab; label: string; icon: typeof Sparkles; badge?: number }> = [
    { id: 'clients', label: copy.connectTabs.clients, icon: Sparkles },
    { id: 'git-sync', label: copy.connectTabs.sync, icon: GitBranch },
    ...(isAdmin
      ? [
          {
            id: 'tokens' as const,
            label: copy.connectTabs.tokens,
            icon: KeyRound,
            ...(activeTokenCount > 0 ? { badge: activeTokenCount } : {}),
          },
          { id: 'webhooks' as const, label: copy.connectTabs.webhooks, icon: Webhook },
        ]
      : []),
  ];

  const isSelectedFeatured = featuredIds.includes(setup.id);
  // Assistants take the address itself, which the box under the list already shows.
  const addressIsSetup = setup.snippet === mcpEndpoint;
  const simpleNote = copy.mode === 'simple' ? setup.simpleNote : undefined;
  const clientNote = readOnlyDemo
    ? 'Read-only preview: connect without signing in to explore 9 read-only MCP tools.'
    : simpleNote
      ? simpleNote
      : !isAdmin
        ? setup.note.replace(
            'Create a token below instead for headless or CI use.',
            'For headless or CI use, ask an admin for an access token.',
          )
        : setup.note;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="tokens-dialog-title"
      className="app-dialog w-[min(46rem,calc(100vw-2rem))] overflow-hidden"
    >
      {/* Header */}
      <div className="dialog-head flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="tokens-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)] truncate">
            {copy.connectAiLabel}
          </h2>
          <p className="text-2xs text-[var(--ink-muted)] truncate">{copy.connectAiSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close tokens dialog"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Horizontal Tab Bar */}
      {!readOnlyDemo && (
        <div
          role="tablist"
          aria-label="Connection sections"
          className="px-5 border-b border-[var(--border-subtle)] flex items-center gap-1 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition cursor-pointer whitespace-nowrap -mb-px ${
                  selected
                    ? 'border-[var(--accent)] text-[var(--accent)]'
                    : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.badge !== undefined && (
                  <span
                    className={`text-2xs px-1.5 py-0.2 rounded-full tabular-nums ${
                      selected
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {copyFailed && (
        <p role="alert" className="px-5 py-2 text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border-b border-[var(--status-red-border)]">
          Could not copy. Select the text and copy it manually.
        </p>
      )}

      <div className="p-5 max-h-[70dvh] overflow-y-auto app-scroll text-xs bg-[var(--bg-card)] space-y-4">
        {/* TAB 1: AI CLIENTS */}
        {(activeTab === 'clients' || readOnlyDemo) && (
          <div className="space-y-4">
            {/* Compact 1-row MCP URL bar */}
            {!addressIsSetup && <div className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
              <span className="text-2xs font-semibold uppercase tracking-wide text-[var(--ink-muted)] shrink-0">
                {copy.addressLabel}
              </span>
              <code className="flex-1 min-w-0 truncate select-all font-mono text-xs text-[var(--accent)]">
                {mcpEndpoint}
              </code>
              <button
                type="button"
                onClick={() => void copyValue(mcpEndpoint, 'endpoint', 'MCP endpoint copied')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer shrink-0"
              >
                {copiedKey === 'endpoint' ? (
                  <>
                    <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" aria-hidden="true" />
                    <span>Copy URL</span>
                  </>
                )}
              </button>
            </div>}

            {/* Featured client grid + expandable full directory */}
            <section aria-labelledby="connect-client-title" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="connect-client-title" className="text-xs font-semibold text-[var(--ink-primary)]">
                  {showAllClients ? `All clients (${visibleSetups.length})` : 'Pick your app'}
                </h3>
                <div className="flex items-center gap-2">
                  {showAllClients && (
                    <div className="relative">
                      <Search className="w-3 h-3 text-[var(--ink-faint)] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                      <input
                        type="search"
                        value={clientQuery}
                        onChange={(e) => setClientQuery(e.target.value)}
                        placeholder="Filter clients…"
                        aria-label="Filter AI clients"
                        className="pl-6 pr-2 py-1 w-36 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-sm text-2xs focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowAllClients((v) => !v);
                      setClientQuery('');
                    }}
                    className="inline-flex items-center gap-1 text-2xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    <span>{showAllClients ? 'Show top 6' : `All ${setups.length} clients`}</span>
                    {showAllClients ? (
                      <ChevronUp className="w-3 h-3" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3 h-3" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {visibleSetups.length === 0 ? (
                <div className="py-4 text-center text-[var(--ink-muted)] border border-dashed border-[var(--border-default)] rounded-lg">
                  No clients match &ldquo;{clientQuery}&rdquo;.
                </div>
              ) : (
                <div role="tablist" aria-label="Client" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {visibleSetups.map((s) => {
                    const selected = s.id === setup.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        style={brandStyle(CLIENT_BRAND_THEMES[s.id]) as CSSProperties}
                        onClick={() => {
                          setClient(s.id);
                          setCopiedKey(null);
                        }}
                        className={`text-left px-3 py-2.5 rounded-lg border transition cursor-pointer flex items-center gap-2.5 ${
                          selected
                            ? 'brand-card-selected'
                            : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/60'
                        }`}
                      >
                        <ClientBrandBadge clientId={s.id} size="md" />
                        <div className="min-w-0 flex-1">
                          <div className={`text-xs font-semibold truncate ${selected ? 'brand-label-selected' : 'text-[var(--ink-primary)]'}`}>
                            {s.label}
                          </div>
                          <div className="text-2xs text-[var(--ink-muted)] truncate mt-0.5">
                            {CLIENT_TAGLINES[s.id]}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {!showAllClients && !isSelectedFeatured && (
                <p className="text-2xs text-[var(--ink-muted)]">
                  Showing setup for <strong className="text-[var(--ink-primary)]">{setup.label}</strong>.
                </p>
              )}
            </section>

            {/* Focused setup snippet */}
            <div role="tabpanel" aria-label={setup.label} className="rounded-lg border border-[var(--border-subtle)] overflow-hidden">
              <div className="px-3.5 py-2 flex items-center justify-between gap-2 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)]">
                <div className="min-w-0 flex items-center gap-2">
                  <ClientBrandBadge clientId={setup.id} size="sm" />
                  <span className="font-semibold text-xs text-[var(--ink-primary)]">{setup.label}</span>
                  <span className="text-2xs font-mono text-[var(--ink-muted)] truncate">{addressIsSetup ? copy.addressLabel : setup.snippetLabel}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {setup.installUrl && (
                    <a
                      href={setup.installUrl}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm btn-lit text-2xs font-medium"
                    >
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      <span>{setup.installLabel}</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void copyValue(setup.snippet, 'snippet', `${setup.label} setup copied`)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {copiedKey === 'snippet' ? (
                      <>
                        <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
              <pre className="p-3.5 font-mono text-2xs text-[var(--ink-primary)] bg-[var(--bg-canvas)] overflow-x-auto app-scroll whitespace-pre">
                {setup.snippet}
              </pre>
            </div>

            <p className="text-2xs text-[var(--ink-muted)]">{clientNote}</p>

            {/* Compact single-row verify & voice handoff bar */}
            <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-2xs text-[var(--ink-muted)]">
              <span>{copy.tryItLabel}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void copyValue(
                      'List the pages in my Distral Docs workspace and summarize the latest one.',
                      'test-prompt',
                      'Test prompt copied',
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {copiedKey === 'test-prompt' ? (
                    <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>{copiedKey === 'test-prompt' ? 'Copied' : 'Copy test prompt'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void copyValue(
                      'Whenever we wrap up a brainstorm or lock in concrete product, architecture, or project decisions, proactively offer to save them into Distral Docs. When calling capture_brainstorm, include all specific decisions, rejected alternatives, numbers, constraints, and follow-up tickets (title, priority, owner, tracker) rather than a brief recap.',
                      'voice-hint',
                      'Voice handoff instruction copied',
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {copiedKey === 'voice-hint' ? (
                    <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>{copiedKey === 'voice-hint' ? 'Copied' : 'Voice prompt'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: GIT & CI SYNC */}
        {!readOnlyDemo && activeTab === 'git-sync' && (
          <div className="space-y-4">
            {/* Auto-sync policy & coverage bar */}
            <div className="p-3.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--ink-primary)]">
                  {syncCoverage
                    ? `Auto-sync policy · ${syncCoverage.mapped_pages} of ${syncCoverage.total_pages} pages mapped`
                    : 'Auto-sync policy'}
                </div>
                <div className="text-2xs text-[var(--ink-muted)] mt-0.5">
                  {syncCoverage && syncCoverage.mapped_pages === 0
                    ? 'Fallback search keeps Day 1 working. Ask your AI to map code_paths for deterministic matching.'
                    : 'Matches changed files to code_paths and 1-hop ontology relations, and reconciles config facts.'}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isAdmin && autoSyncMode && !tokenError && (
                  <select
                    aria-label="Auto-sync mode"
                    value={autoSyncMode}
                    disabled={savingSyncMode}
                    onChange={(e) => void handleSyncModeChange(e.target.value as AutoSyncMode)}
                    className="px-2.5 py-1.5 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm text-xs font-medium text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none cursor-pointer disabled:opacity-60"
                  >
                    <option value="direct_when_in_scope">Direct when docs in scope</option>
                    <option value="propose">Always propose</option>
                    <option value="off">Off</option>
                  </select>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void copyValue(
                      ciSnippets.bootstrapPrompt,
                      'ci-mapping-prompt',
                      'AI mapping prompt copied',
                    )
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-sm text-2xs font-medium border cursor-pointer transition ${
                    syncCoverage && syncCoverage.mapped_pages === 0
                      ? 'btn-lit border-transparent'
                      : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {copiedKey === 'ci-mapping-prompt' ? (
                    <>
                      <Check className="w-3 h-3" aria-hidden="true" />
                      <span>Prompt copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" aria-hidden="true" />
                      <span>Copy AI mapping prompt</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* 3-provider selector */}
            <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="Sync provider">
              {(
                [
                  { id: 'github', label: 'GitHub', sub: 'App webhook or Action' },
                  { id: 'gitlab', label: 'GitLab', sub: 'Cloud & self-hosted' },
                  { id: 'jenkins', label: 'Jenkins / CI', sub: 'Deploy & build facts' },
                ] as const
              ).map((p) => {
                const selected = gitProvider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    style={brandStyle(GIT_PROVIDER_THEMES[p.id]) as CSSProperties}
                    onClick={() => setGitProvider(p.id)}
                    className={`text-left px-3 py-2.5 rounded-lg border transition cursor-pointer flex items-center gap-2.5 ${
                      selected
                        ? 'brand-card-selected'
                        : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/60'
                    }`}
                  >
                    <GitProviderBadge provider={p.id} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className={`text-xs font-semibold truncate ${selected ? 'brand-label-selected' : 'text-[var(--ink-primary)]'}`}>
                        {p.label}
                      </div>
                      <div className="text-2xs text-[var(--ink-muted)] mt-0.5 truncate">{p.sub}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            {gitProvider === 'github' && (
              <div className="rounded-lg border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <GitProviderBadge provider="github" size="sm" />
                    <span className="text-xs font-semibold text-[var(--ink-primary)] truncate">GitHub App Webhook</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyValue(githubWebhookUrl, 'gh-url', 'GitHub webhook URL copied')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {copiedKey === 'gh-url' ? <Check className="w-3 h-3 text-[var(--status-green)]" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'gh-url' ? 'Copied' : 'Copy URL'}</span>
                  </button>
                </div>
                <code className="block px-3 py-2 rounded-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--accent)] break-all">
                  {githubWebhookUrl}
                </code>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-2xs">
                  <div className="p-2.5 rounded-sm bg-[var(--bg-subtle)]/70">
                    <div className="font-semibold text-[var(--ink-primary)] mb-1">App Permissions</div>
                    <ul className="space-y-0.5 text-[var(--ink-secondary)]">
                      <li>Checks: Read &amp; write</li>
                      <li>Contents: Read-only</li>
                      <li>Pull requests: Read &amp; write</li>
                    </ul>
                  </div>
                  <div className="p-2.5 rounded-sm bg-[var(--bg-subtle)]/70">
                    <div className="font-semibold text-[var(--ink-primary)] mb-1">Subscribe to Events</div>
                    <ul className="space-y-0.5 text-[var(--ink-secondary)]">
                      <li><code>push</code> (default branch)</li>
                      <li><code>pull_request</code> (open &amp; merge)</li>
                      <li><code>installation</code> (Cloud hub)</li>
                    </ul>
                  </div>
                </div>
                <p className="text-2xs text-[var(--ink-muted)]">
                  Open PRs post a read-only check &amp; comment. Merged PRs and pushes draft lock-safe proposals automatically.
                </p>

                {/* Upstream GitHub Actions setup option */}
                <details className="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30">
                  <summary className="px-3 py-2 text-2xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer select-none">
                    Or use GitHub Actions workflow instead of the App
                  </summary>
                  <div className="px-3 pb-3 pt-2 border-t border-[var(--border-subtle)] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div role="group" aria-label="GitHub sync mode" className="flex flex-wrap gap-1">
                        {(
                          [
                            { id: 'comment', label: 'Merge comment' },
                            { id: 'propose', label: 'Merge proposal' },
                            { id: 'rewrite', label: 'Written update' },
                            { id: 'pr-comment', label: 'PR preview comment' },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            aria-pressed={ciMode === m.id}
                            onClick={() => {
                              setCiMode(m.id);
                              setCopiedKey(null);
                            }}
                            className={`px-2 py-1 rounded-sm text-2xs font-medium border cursor-pointer transition ${
                              ciMode === m.id
                                ? 'bg-[var(--bg-active)] border-[var(--border-default)] text-[var(--ink-primary)]'
                                : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={creatingCiToken}
                          onClick={() => void handleCreateCiToken()}
                          className="px-2.5 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-60"
                        >
                          {creatingCiToken ? 'Creating…' : 'Create CI Token'}
                        </button>
                      )}
                    </div>
                    <div className="rounded-sm border border-[var(--border-subtle)] overflow-hidden">
                      <div className="px-3 py-1.5 flex items-center justify-between gap-2 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)]">
                        <div className="inline-flex rounded-xs bg-[var(--bg-card)] p-0.5">
                          {(
                            [
                              { id: 'cli', label: 'gh CLI' },
                              { id: 'yaml', label: 'Workflow YAML' },
                            ] as const
                          ).map((fmt) => (
                            <button
                              key={fmt.id}
                              type="button"
                              aria-pressed={ciFormat === fmt.id}
                              onClick={() => {
                                setCiFormat(fmt.id);
                                setCopiedKey(null);
                              }}
                              className={`px-2 py-0.5 rounded-xs text-2xs font-medium cursor-pointer transition ${
                                ciFormat === fmt.id
                                  ? 'bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                              }`}
                            >
                              {fmt.label}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void copyValue(
                              ciFormat === 'cli' ? ciSnippets.cliCommand : ciSnippets.workflowYaml,
                              'ci-snippet',
                              ciFormat === 'cli' ? 'gh setup command copied' : 'Workflow YAML copied',
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          {copiedKey === 'ci-snippet' ? (
                            <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                          ) : (
                            <Copy className="w-3 h-3" aria-hidden="true" />
                          )}
                          <span>{copiedKey === 'ci-snippet' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <pre className="p-3 font-mono text-2xs text-[var(--ink-primary)] bg-[var(--bg-canvas)] overflow-x-auto app-scroll whitespace-pre">
                        {ciFormat === 'cli' ? ciSnippets.cliCommand : ciSnippets.workflowYaml}
                      </pre>
                    </div>
                  </div>
                </details>
              </div>
            )}

            {gitProvider === 'gitlab' && (
              <div className="rounded-lg border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <GitProviderBadge provider="gitlab" size="sm" />
                    <span className="text-xs font-semibold text-[var(--ink-primary)] truncate">GitLab Webhook (Cloud or self-hosted)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyValue(gitlabWebhookUrl, 'gl-url', 'GitLab webhook URL copied')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {copiedKey === 'gl-url' ? <Check className="w-3 h-3 text-[var(--status-green)]" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'gl-url' ? 'Copied' : 'Copy URL'}</span>
                  </button>
                </div>
                <code className="block px-3 py-2 rounded-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--accent)] break-all">
                  {gitlabWebhookUrl}
                </code>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-2xs">
                  <div className="p-2.5 rounded-sm bg-[var(--bg-subtle)]/70">
                    <div className="font-semibold text-[var(--ink-primary)] mb-1">Server Env Vars</div>
                    <ul className="space-y-0.5 font-mono text-[var(--ink-secondary)]">
                      <li>GITLAB_BASE_URL</li>
                      <li>GITLAB_ACCESS_TOKEN</li>
                      <li>GITLAB_WEBHOOK_SECRET</li>
                    </ul>
                  </div>
                  <div className="p-2.5 rounded-sm bg-[var(--bg-subtle)]/70">
                    <div className="font-semibold text-[var(--ink-primary)] mb-1">GitLab Triggers</div>
                    <ul className="space-y-0.5 text-[var(--ink-secondary)]">
                      <li>Push events (default branch)</li>
                      <li>Merge request events</li>
                      <li>Header: <code>X-Gitlab-Token</code></li>
                    </ul>
                  </div>
                </div>
                <p className="text-2xs text-[var(--ink-muted)]">
                  Runs fully inside your VPC—no inbound SaaS access or cloud IP allowlisting needed.
                </p>
              </div>
            )}

            {gitProvider === 'jenkins' && (
              <div className="rounded-lg border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <GitProviderBadge provider="jenkins" size="sm" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--ink-primary)]">Jenkinsfile Post-Build Hook</div>
                      <div className="text-2xs text-[var(--ink-muted)]">
                        Posts build/deploy facts directly to <code>/api/sync/ci-event</code> for ontology reconciliation.
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('tokens');
                          setLabel('jenkins-ci');
                          setShowTokenForm(true);
                        }}
                        className="px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        Mint CI token
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void copyValue(jenkinsSnippet, 'jenkins-snippet', 'Jenkinsfile snippet copied')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm btn-lit text-2xs font-medium cursor-pointer"
                    >
                      {copiedKey === 'jenkins-snippet' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'jenkins-snippet' ? 'Copied' : 'Copy snippet'}</span>
                    </button>
                  </div>
                </div>
                <pre className="p-3 rounded-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--ink-primary)] overflow-x-auto app-scroll whitespace-pre">
                  {jenkinsSnippet}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: TOKENS & OAUTH */}
        {!readOnlyDemo && isAdmin && activeTab === 'tokens' && (
          <div className="space-y-4">
            {tokenError && <ErrorRecoveryBanner message={tokenError} onRetry={() => void refresh()} />}

            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-[var(--ink-primary)]">
                  Personal Access Tokens ({tokens.length})
                </h3>
                <p className="text-2xs text-[var(--ink-muted)]">
                  Use scoped Bearer tokens for CI pipelines, Jenkins, and headless agents.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowTokenForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 btn-lit font-medium rounded-sm cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{showTokenForm ? 'Cancel' : 'New token'}</span>
              </button>
            </div>

            {showTokenForm && (
              <form
                onSubmit={handleCreate}
                className="space-y-3 rounded-lg border border-[var(--border-subtle)] p-4 bg-[var(--bg-subtle)]/40"
              >
                <div className={`grid grid-cols-1 gap-3 ${choosesSpaces ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
                  <div>
                    <label className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                      Label
                    </label>
                    <input
                      type="text"
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                      required
                      className="w-full px-2.5 py-1.5 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                  {choosesSpaces && (
                    <div>
                      <label className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                        Workspaces
                      </label>
                      <input
                        type="text"
                        value={workspaces}
                        onChange={(e) => setWorkspaces(e.target.value)}
                        placeholder="* or default"
                        className="w-full px-2.5 py-1.5 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                      Task Policy
                    </label>
                    <input
                      type="text"
                      value={taskPolicy}
                      onChange={(e) => setTaskPolicy(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 cursor-pointer text-[var(--ink-secondary)]">
                      <input
                        type="checkbox"
                        checked={writeScope}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setWriteScope(checked);
                          if (!checked) setOperationalScope(false);
                        }}
                        className="accent-[var(--accent)]"
                      />
                      <span>
                        Grant <code>knowledge:write</code>
                      </span>
                    </label>
                    {writeScope && (
                      <label className="flex items-center gap-2 cursor-pointer text-[var(--ink-secondary)]">
                        <input
                          type="checkbox"
                          checked={operationalScope}
                          onChange={(e) => setOperationalScope(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <span>
                          Trusted CI evidence (<code>evidence:operational</code>)
                        </span>
                      </label>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 btn-lit font-medium rounded-sm cursor-pointer"
                  >
                    Create token
                  </button>
                </div>
              </form>
            )}

            {newToken && (
              <div className="p-3.5 rounded-lg bg-[var(--status-green-bg)] border border-[var(--status-green-border)] space-y-2">
                <div className="font-semibold text-[var(--status-green)]">
                  Copy this token now — it will not be shown again:
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 p-2 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs break-all">
                    {newToken}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyValue(newToken, 'new-token', 'Token copied')}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] cursor-pointer text-[var(--status-green)] font-medium"
                  >
                    {copiedKey === 'new-token' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'new-token' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
            )}

            {tokensLoading ? (
              <ListViewSkeleton rows={2} showChips={false} height="row" label="Loading access tokens…" />
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
                {tokens.length === 0 ? (
                  <div className="px-4 py-4 text-[var(--ink-muted)] text-center">No access tokens created yet.</div>
                ) : (
                  tokens.map((tok) => (
                    <div
                      key={tok.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--ink-primary)] flex items-center gap-2">
                          <span>{tok.label}</span>
                          {tok.revoked_at && (
                            <span className="text-2xs font-medium px-1.5 py-0.5 rounded-full text-[var(--status-red)] bg-[var(--status-red-bg)]">
                              Revoked
                            </span>
                          )}
                        </div>
                        <div className="text-2xs text-[var(--ink-muted)] font-mono truncate">
                          {tok.scopes.join(', ')}
                          {(choosesSpaces || !tok.workspaces.includes('*')) && ` · workspaces: ${tok.workspaces.join(',')}`}
                        </div>
                      </div>
                      {!tok.revoked_at && (
                        <button
                          type="button"
                          onClick={() => void handleRevoke(tok.id)}
                          className="p-1.5 text-[var(--status-red)] hover:bg-[var(--status-red-bg)] rounded-sm cursor-pointer transition"
                          title="Revoke token"
                          aria-label={`Revoke ${tok.label}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
              <summary className="px-4 py-3 text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer select-none">
                OAuth clients (for Gemini Enterprise &amp; custom connectors)
              </summary>
              <div className="px-4 pb-4 pt-2 border-t border-[var(--border-subtle)]">
                <OAuthClientsSection open={open && activeTab === 'tokens'} onNotify={onNotify} />
              </div>
            </details>

            <ConnectRelaySection open={open && activeTab === 'tokens'} onNotify={onNotify} />
          </div>
        )}

        {/* TAB 4: WEBHOOKS & TOOLS */}
        {!readOnlyDemo && isAdmin && activeTab === 'webhooks' && (
          <div className="space-y-4">
            <WebhooksSection open={open && activeTab === 'webhooks'} onNotify={onNotify} />

            <div className="p-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--ink-primary)]">Search index</div>
                <div className="text-2xs text-[var(--ink-muted)] mt-0.5">
                  {rebuildInfo ||
                    (copy.mode === 'simple'
                      ? 'Rebuild the search index if recent pages are missing.'
                      : 'Rebuild the SQLite FTS5 search index anytime from Git.')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRebuild()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-sm font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer transition shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Rebuild Index</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
