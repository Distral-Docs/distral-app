import { BASE_PATH } from '../ui/base-path';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type React from 'react';
import { Check, Copy, ExternalLink, KeyRound, RefreshCw, Trash2, X } from 'lucide-react';
import { api, ApiError, type AutoSyncMode, type PatMetadata } from '../api';
import {
  clientSetups,
  githubSyncSnippets,
  type ClientCategory,
  type ClientId,
  type GithubSyncMode,
} from '../ui/connect-clients';
import { copyText, useNativeDialog } from '../ui/platform';
import { OAuthClientsSection } from './OAuthClientsSection';
import { ConnectRelaySection } from './ConnectRelaySection';
import { WebhooksSection } from './WebhooksSection';
import { useModeCopy } from './DeveloperMode';
import { ErrorRecoveryBanner, ListViewSkeleton } from './UiStates';

/** Simple mode tucks tokens and OAuth apps behind one disclosure; Developer mode shows them open. */
function AdvancedSection({
  collapsed,
  label,
  children,
}: {
  collapsed: boolean;
  label: string;
  children: React.ReactNode;
}) {
  if (!collapsed) return <>{children}</>;
  return (
    <details className="group border-t border-[var(--border-subtle)] pt-2">
      <summary className="py-2 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer select-none">
        {label}
      </summary>
      <div className="pt-2 space-y-5">{children}</div>
    </details>
  );
}

export function TokensModal({
  open,
  readOnlyDemo = false,
  isAdmin,
  onClose,
  onNotify,
}: {
  open: boolean;
  /** True on read-only live preview instances: hides PAT minter, OAuth clients, relay, and rebuild index. */
  readOnlyDemo?: boolean;
  /** Tokens, OAuth clients, the relay and webhooks are an admin's; nobody else's browser asks for them. */
  isAdmin: boolean;
  onClose: () => void;
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const copy = useModeCopy();
  const [tokens, setTokens] = useState<PatMetadata[]>([]);
  const [label, setLabel] = useState('claude-code');
  const [workspaces, setWorkspaces] = useState('*');
  const [writeScope, setWriteScope] = useState(true);
  const [operationalScope, setOperationalScope] = useState(false);
  const [taskPolicy, setTaskPolicy] = useState('coding-agent-docs');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);
  const [clientCategory, setClientCategory] = useState<ClientCategory>(
    copy.mode === 'simple' ? 'assistant' : 'coding',
  );
  const [activeSection, setActiveSection] = useState<ClientCategory | 'ci'>(
    copy.mode === 'simple' ? 'assistant' : 'coding',
  );
  const [client, setClient] = useState<ClientId>(
    copy.mode === 'simple' ? 'claude' : 'claude-code',
  );
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [copiedVoiceHint, setCopiedVoiceHint] = useState(false);
  const [copiedTestPrompt, setCopiedTestPrompt] = useState(false);
  const [copiedCiSnippet, setCopiedCiSnippet] = useState(false);
  const [copiedCiPrompt, setCopiedCiPrompt] = useState(false);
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

  async function copyValue(value: string, setCopied: (copied: boolean) => void, message: string) {
    const ok = await copyText(value);
    setCopied(ok);
    setCopyFailed(!ok);
    if (!ok) return;
    onNotify?.(message);
    setTimeout(() => setCopied(false), 1600);
  }

  useNativeDialog(dialogRef, open, onClose);

  async function refresh() {
    setTokensLoading(true);
    try {
      const res = await api.listTokens();
      setTokens(res.tokens);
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
      const preferredCategory: ClientCategory = copy.mode === 'simple' ? 'assistant' : 'coding';
      setClientCategory(preferredCategory);
      setActiveSection(preferredCategory);
      const firstForMode = clientSetups('/mcp').find((s) => s.category === preferredCategory);
      if (firstForMode) setClient(firstForMode.id);
      setCopyFailed(false);
      setNewToken(null);
      setCopiedToken(false);
      setCopiedEndpoint(false);
      setCopiedSnippet(false);
      setCopiedTestPrompt(false);
      setCopiedCiSnippet(false);
      setCopiedCiPrompt(false);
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
        workspaces: ws.length > 0 ? ws : ['*'],
        task_policy_id: taskPolicy.trim() || undefined,
      });
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Could not create the token.');
      return;
    }
    setTokenError(null);
    setNewToken(created.token);
    setCopiedToken(false);
    await refresh();
    onNotify?.('Access token created');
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
      setCopiedToken(false);
      setCopiedCiSnippet(false);
      await refresh();
      onNotify?.('CI access token created');
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Could not create the CI token.');
    } finally {
      setCreatingCiToken(false);
    }
  }

  const mcpEndpoint = typeof window !== 'undefined' ? `${window.location.origin}${BASE_PATH}/mcp` : '/mcp';
  const ciSnippets = githubSyncSnippets(mcpEndpoint, {
    token: newToken ?? undefined,
    mode: ciMode,
  });
  const setups = clientSetups(mcpEndpoint, newToken ?? undefined);
  const categorySetups = setups.filter((s) => s.category === clientCategory);
  const setup = categorySetups.find((s) => s.id === client) ?? categorySetups[0]!;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="tokens-dialog-title"
      className="app-dialog w-[min(42rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="dialog-head flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div>
            <h2 id="tokens-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
              {copy.connectAiLabel}
            </h2>
            <p className="text-2xs text-[var(--ink-muted)]">{copy.connectAiSubtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close tokens dialog"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {copyFailed && (
        <p role="alert" className="px-5 py-2 text-xs text-[var(--status-red)]">
          Could not copy. Select the text and copy it manually.
        </p>
      )}
      <div className="p-5 max-h-[75dvh] overflow-y-auto app-scroll space-y-5 text-xs bg-[var(--bg-card)]">
        {/* MCP Endpoint */}
        <div className="p-4 rounded-lg bg-[var(--bg-subtle)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs font-semibold text-[var(--ink-primary)]">{copy.endpointLabel}</span>
            <button
              type="button"
              onClick={() => copyValue(mcpEndpoint, setCopiedEndpoint, 'MCP endpoint copied')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              {copiedEndpoint ? (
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
          </div>
          <div className="font-mono text-sm text-[var(--ink-primary)] break-all">{mcpEndpoint}</div>
          <div className="text-2xs text-[var(--ink-muted)]">
            {readOnlyDemo ? (
              'This read-only preview exposes MCP tools with no authentication. Self-host Distral Docs or start a Distral Cloud workspace for OAuth 2.1, PAT tokens, and write access.'
            ) : copy.mode === 'developer' ? (
              <>
                Supports OAuth 2.1 + PKCE + DCR (<code>/.well-known/oauth-protected-resource</code>) or
                scoped Bearer tokens{isAdmin ? ' below' : ' from an admin'}.
              </>
            ) : (
              'Paste this address into your AI assistant. It asks you to sign in to this wiki the first time.'
            )}
          </div>
        </div>

        {/* Connect a client */}
        <section aria-labelledby="connect-client-title" className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="connect-client-title" className="text-xs font-semibold text-[var(--ink-secondary)]">
              Connect a client
            </h3>
            <div role="group" aria-label="Client type" className="inline-flex rounded-sm bg-[var(--bg-subtle)] p-0.5">
              {(
                [
                  { id: 'coding', label: 'Coding agents & IDEs' },
                  { id: 'assistant', label: 'AI assistants' },
                  { id: 'ci', label: 'GitHub PR sync' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={activeSection === cat.id}
                  onClick={() => {
                    setActiveSection(cat.id);
                    if (cat.id !== 'ci') {
                      setClientCategory(cat.id);
                      const first = setups.find((s) => s.category === cat.id);
                      if (first) setClient(first.id);
                      setCopiedSnippet(false);
                    } else {
                      setCopiedCiSnippet(false);
                    }
                  }}
                  className={`px-2 py-0.5 rounded-xs text-2xs font-medium cursor-pointer transition ${
                    activeSection === cat.id
                      ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>
          {activeSection === 'ci' ? (
            <div className="space-y-3">
              {/* Readiness strip */}
              <div className="p-3 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-2xs font-semibold text-[var(--ink-primary)]">
                    {syncCoverage
                      ? `${syncCoverage.mapped_pages} of ${syncCoverage.total_pages} pages have Tracked code`
                      : 'Automatic GitHub PR sync'}
                  </div>
                  <p className="text-2xs text-[var(--ink-muted)]">
                    {syncCoverage && syncCoverage.mapped_pages === 0
                      ? 'Fallback search keeps Day 1 working. Ask your AI to map pages for deterministic matching.'
                      : 'PRs matching a page’s code_paths trigger comments, proposals, or sticky previews.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!readOnlyDemo && isAdmin && autoSyncMode && !tokenError && (
                    <select
                      aria-label="CI auto-sync mode"
                      value={autoSyncMode}
                      disabled={savingSyncMode}
                      onChange={(e) => void handleSyncModeChange(e.target.value as AutoSyncMode)}
                      className="px-2 py-1 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-sm text-2xs font-medium text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none cursor-pointer disabled:opacity-60"
                    >
                      <option value="direct_when_in_scope">Direct in scope</option>
                      <option value="propose">Always propose</option>
                      <option value="off">Off</option>
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void copyValue(
                        ciSnippets.bootstrapPrompt,
                        setCopiedCiPrompt,
                        'AI mapping prompt copied',
                      )
                    }
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-sm text-2xs font-medium border cursor-pointer transition ${
                      syncCoverage && syncCoverage.mapped_pages === 0
                        ? 'btn-lit border-transparent'
                        : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {copiedCiPrompt ? (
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

              {/* Mode + format controls + 1-click CI token */}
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
                        setCopiedCiSnippet(false);
                      }}
                      className={`px-2 py-1 rounded-sm text-2xs font-medium border cursor-pointer transition ${
                        ciMode === m.id
                          ? 'bg-[var(--bg-active)] border-transparent text-[var(--ink-primary)]'
                          : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {!readOnlyDemo && isAdmin && !tokenError && (
                  <button
                    type="button"
                    disabled={creatingCiToken}
                    onClick={() => void handleCreateCiToken()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm btn-lit text-2xs font-medium cursor-pointer disabled:opacity-60 transition"
                  >
                    <KeyRound className="w-3 h-3" aria-hidden="true" />
                    <span>{creatingCiToken ? 'Creating…' : newToken ? 'Replace CI token' : 'Create CI token'}</span>
                  </button>
                )}
              </div>

              {ciMode === 'rewrite' && (
                <p className="text-2xs text-[var(--ink-secondary)]">
                  A model you choose writes the finished update of each affected page, and a person approves it here. It uses
                  your own key for that model, stored in GitHub. Your code goes to the model’s provider, not to Distral.
                </p>
              )}

              {/* Snippet panel */}
              <div className="rounded-lg border border-[var(--border-subtle)] overflow-hidden">
                <div className="px-3 py-1.5 flex items-center justify-between gap-2 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)]">
                  <div role="group" aria-label="Snippet format" className="inline-flex rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5">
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
                          setCopiedCiSnippet(false);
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
                        setCopiedCiSnippet,
                        ciFormat === 'cli' ? 'gh setup command copied' : 'Workflow YAML copied',
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {copiedCiSnippet ? (
                      <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3 h-3" aria-hidden="true" />
                    )}
                    <span>{copiedCiSnippet ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="p-3 min-h-[120px] font-mono text-2xs text-[var(--ink-primary)] bg-[var(--bg-canvas)] overflow-x-auto app-scroll whitespace-pre">
                  {ciFormat === 'cli' ? ciSnippets.cliCommand : ciSnippets.workflowYaml}
                </pre>
              </div>
              <p className="text-2xs text-[var(--ink-muted)]">
                {newToken
                  ? 'Your new CI token is filled into the gh CLI command above — run it from your repo root, then commit and push .github/workflows/distral-sync.yml.'
                  : readOnlyDemo
                    ? 'Self-host Distral Docs or launch a Distral Cloud workspace to mint a CI token and connect GitHub Actions.'
                    : 'Click Create CI Token to pre-fill the gh CLI command with a scoped token, or copy the Workflow YAML and set DISTRAL_URL and DISTRAL_TOKEN in GitHub.'}
              </p>
            </div>
          ) : (
          <>
          <div role="tablist" aria-label="Client" className="flex flex-wrap gap-1">
            {categorySetups.map((s) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={s.id === setup.id}
                onClick={() => {
                  setClient(s.id);
                  setCopiedSnippet(false);
                }}
                className={`px-2 py-1 rounded-sm text-2xs font-medium border cursor-pointer transition ${
                  s.id === setup.id
                    ? 'bg-[var(--bg-active)] border-transparent text-[var(--ink-primary)]'
                    : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-label={setup.label} className="rounded-lg border border-[var(--border-subtle)] overflow-hidden">
            <div className="px-3 py-1.5 flex items-center justify-between gap-2 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)]">
              <span className="text-2xs font-mono text-[var(--ink-muted)]">{setup.snippetLabel}</span>
              <div className="flex items-center gap-1.5">
                {setup.installUrl && (
                  <a
                    href={setup.installUrl}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-sm btn-lit text-2xs font-medium"
                  >
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    <span>{setup.installLabel}</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => copyValue(setup.snippet, setCopiedSnippet, `${setup.label} setup copied`)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {copiedSnippet ? (
                    <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>{copiedSnippet ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>
            <pre className="p-3 min-h-[96px] font-mono text-2xs text-[var(--ink-primary)] bg-[var(--bg-canvas)] overflow-x-auto app-scroll whitespace-pre">
              {setup.snippet}
            </pre>
          </div>
          <p className="text-2xs text-[var(--ink-muted)]">
            {readOnlyDemo
              ? 'No sign-in or access token needed. This live preview exposes 9 read-only MCP tools.'
              : !isAdmin
                ? setup.note.replace(
                    'Create a token below instead for headless or CI use.',
                    'For headless or CI use, ask an admin for an access token.',
                  )
              : copy.mode === 'simple'
                ? setup.note.replace(
                    'Create a token below instead for headless or CI use.',
                    'Open Advanced below to create an access token for headless or CI use.',
                  )
                : setup.note}
          </p>
          </>
          )}
        </section>

        {/* Quick verification test prompt */}
        <section className="pt-4 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="text-2xs font-semibold text-[var(--ink-primary)]">
              Test your connection
            </div>
            <p className="text-2xs text-[var(--ink-muted)]">
              Ask your AI: &ldquo;List the pages in my Distral Docs workspace and summarize the latest one.&rdquo;
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              void copyValue(
                'List the pages in my Distral Docs workspace and summarize the latest one.',
                setCopiedTestPrompt,
                'Test prompt copied',
              )
            }
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer shrink-0"
          >
            {copiedTestPrompt ? (
              <>
                <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" aria-hidden="true" />
                <span>Copy test prompt</span>
              </>
            )}
          </button>
        </section>

        {/* Mobile voice 1-tap handoff (collapsible disclosure) */}
        <details className="group border-t border-[var(--border-subtle)] pt-2">
          <summary className="py-2 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer select-none">
            Save voice chats from your phone (optional)
          </summary>
          <div className="pb-2 pt-1 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <p className="text-2xs text-[var(--ink-muted)] leading-relaxed">
                Paste into Claude Instructions, Gemini Personal Intelligence, or ChatGPT Custom Instructions so voice chats turn into versioned docs and follow-up tickets with one confirmation tap.
              </p>
              <button
                type="button"
                onClick={async () => {
                  const text =
                    'Whenever we wrap up a brainstorm or lock in concrete product, architecture, or project decisions, proactively offer to save them into Distral Docs. When calling capture_brainstorm, include all specific decisions, rejected alternatives, numbers, constraints, and follow-up tickets (title, priority, owner, tracker) rather than a brief recap.';
                  await copyValue(text, setCopiedVoiceHint, 'Voice handoff instruction copied');
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer shrink-0"
              >
                {copiedVoiceHint ? (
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
        </details>

        {!readOnlyDemo && !isAdmin && (
          <p className="pt-3 border-t border-[var(--border-subtle)] text-xs text-[var(--ink-muted)]">
            Access tokens, OAuth clients and webhooks are set up by an admin. Ask one if a tool needs a token.
          </p>
        )}

        {!readOnlyDemo && isAdmin && (
        <AdvancedSection collapsed={copy.mode === 'simple'} label={copy.advancedLabel}>
        {tokenError && <ErrorRecoveryBanner message={tokenError} onRetry={() => void refresh()} />}

        {/* Token Minter */}
        <form
          onSubmit={handleCreate}
          className="space-y-3.5 rounded-lg border border-[var(--border-subtle)] p-4 bg-[var(--bg-card)]"
        >
          <div className="font-semibold text-sm text-[var(--ink-primary)]">
            Create Personal Access Token
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                Label
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
                className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                Workspaces
              </label>
              <input
                type="text"
                value={workspaces}
                onChange={(e) => setWorkspaces(e.target.value)}
                placeholder="* or distral,default"
                className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm font-mono focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                Task Policy
              </label>
              <input
                type="text"
                value={taskPolicy}
                onChange={(e) => setTaskPolicy(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm font-mono focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2.5 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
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
                  Grant <code>knowledge:write</code> (uncheck for read-only)
                </span>
              </label>
              <button
                type="submit"
                className="px-3.5 py-1.5 btn-lit font-medium rounded-sm cursor-pointer transition"
              >
                Create Token
              </button>
            </div>
            {writeScope && (
              <label className="flex items-start gap-2 cursor-pointer text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={operationalScope}
                  onChange={(e) => setOperationalScope(e.target.checked)}
                  className="accent-[var(--accent)] mt-0.5"
                />
                <span>
                  Trusted operational evidence (<code>evidence:operational</code>)
                  <span className="block text-2xs text-[var(--ink-muted)]">
                    Only for CI/CD or deploy webhooks that should auto-verify runtime state. Leave off for AI assistants.
                  </span>
                </span>
              </label>
            )}
          </div>
        </form>

        {newToken && (
          <div className="p-3.5 rounded-lg bg-[var(--status-green-bg)] border border-[var(--status-green-border)] space-y-2">
            <div className="font-semibold text-[var(--status-green)]">
              Copy this token now. It won’t be shown again.
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 p-2 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs break-all">
                {newToken}
              </code>
              <button
                type="button"
                onClick={() => copyValue(newToken, setCopiedToken, 'Token copied')}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] cursor-pointer text-[var(--status-green)] font-medium"
              >
                {copiedToken ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedToken ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Issued Tokens */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-[var(--ink-secondary)]">
            Issued tokens ({tokens.length})
          </div>
          {tokensLoading ? (
            <ListViewSkeleton rows={2} showChips={false} height="row" label="Loading access tokens…" />
          ) : (
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
            {tokens.length === 0 ? (
              <div className="px-4 py-3.5 text-[var(--ink-muted)]">No access tokens created yet.</div>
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
                        <span className="text-2xs font-normal text-[var(--status-red)]">
                          Revoked
                        </span>
                      )}
                    </div>
                    <div className="text-2xs text-[var(--ink-muted)]">
                      Can {tok.scopes.join(', ')} in {tok.workspaces.includes('*') ? 'all workspaces' : tok.workspaces.join(', ')}
                    </div>
                  </div>
                  {!tok.revoked_at && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(tok.id)}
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
        </div>

        <OAuthClientsSection open={open} onNotify={onNotify} />

        <ConnectRelaySection open={open} onNotify={onNotify} />

        <WebhooksSection open={open} onNotify={onNotify} />
        </AdvancedSection>
        )}

        {/* Footer Index Utility */}
        {!readOnlyDemo && isAdmin && autoSyncMode && !tokenError && (
        <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--ink-primary)]">Auto-sync mode</div>
            <div className="text-2xs text-[var(--ink-muted)]">
              Controls how AI agents and PR checks sync pages matched by <code>code_paths</code>.
            </div>
          </div>
          <select
            aria-label="Auto-sync mode"
            value={autoSyncMode}
            disabled={savingSyncMode}
            onChange={(e) => void handleSyncModeChange(e.target.value as AutoSyncMode)}
            className="px-2.5 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-sm text-xs font-medium text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none cursor-pointer disabled:opacity-60"
          >
            <option value="direct_when_in_scope">Direct when docs in scope</option>
            <option value="propose">Always propose</option>
            <option value="off">Off</option>
          </select>
        </div>
        )}
        {!readOnlyDemo && isAdmin && (
        <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
          <span className="text-[var(--ink-muted)]">
            {rebuildInfo ||
              (copy.mode === 'simple'
                ? 'Rebuild the search index if recent pages are missing.'
                : 'Rebuild the SQLite FTS5 search index anytime from Git.')}
          </span>
          <button
            type="button"
            onClick={handleRebuild}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-sm font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer transition"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Rebuild Index</span>
          </button>
        </div>
        )}
      </div>
    </dialog>
  );
}
