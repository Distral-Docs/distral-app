import { BASE_PATH } from '../ui/base-path';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type React from 'react';
import { Check, Copy, ExternalLink, KeyRound, RefreshCw, Trash2, X } from 'lucide-react';
import { api, ApiError, type PatMetadata } from '../api';
import { clientSetups, type ClientCategory, type ClientId } from '../ui/connect-clients';
import { useNativeDialog } from '../ui/platform';
import { OAuthClientsSection } from './OAuthClientsSection';
import { ConnectRelaySection } from './ConnectRelaySection';
import { WebhooksSection } from './WebhooksSection';
import { useModeCopy } from './DeveloperMode';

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
    <details className="group rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
      <summary className="px-4 py-3 text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer select-none">
        {label}
      </summary>
      <div className="px-4 pb-4 space-y-5">{children}</div>
    </details>
  );
}

export function TokensModal({
  open,
  readOnlyDemo = false,
  onClose,
  onNotify,
}: {
  open: boolean;
  /** True on read-only live preview instances: hides PAT minter, OAuth clients, relay, and rebuild index. */
  readOnlyDemo?: boolean;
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
  const [clientCategory, setClientCategory] = useState<ClientCategory>('coding');
  const [client, setClient] = useState<ClientId>('claude-code');
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [copiedVoiceHint, setCopiedVoiceHint] = useState(false);
  const [rebuildInfo, setRebuildInfo] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  useNativeDialog(dialogRef, open, onClose);

  async function refresh() {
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
    }
  }

  useEffect(() => {
    if (open) {
      setNewToken(null);
      setCopiedToken(false);
      setCopiedEndpoint(false);
      setCopiedSnippet(false);
      setRebuildInfo(null);
      setOperationalScope(false);
      if (!readOnlyDemo) refresh();
    }
  }, [open, readOnlyDemo]);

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

  const mcpEndpoint = typeof window !== 'undefined' ? `${window.location.origin}${BASE_PATH}/mcp` : '/mcp';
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
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-sm bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
            <KeyRound className="w-4 h-4" aria-hidden="true" />
          </div>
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

      <div className="p-5 max-h-[75dvh] overflow-y-auto app-scroll space-y-5 text-xs bg-[var(--bg-card)]">
        {/* MCP Endpoint */}
        <div className="p-3.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs font-semibold text-[var(--ink-primary)]">{copy.endpointLabel}</span>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard?.writeText(mcpEndpoint);
                setCopiedEndpoint(true);
                onNotify?.('MCP endpoint copied');
                setTimeout(() => setCopiedEndpoint(false), 1600);
              }}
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
          <div className="font-mono text-xs text-[var(--accent)] break-all">{mcpEndpoint}</div>
          <div className="text-2xs text-[var(--ink-muted)]">
            {readOnlyDemo ? (
              'This read-only preview exposes MCP tools with no authentication. Self-host Distral Docs or start a Distral Cloud workspace for OAuth 2.1, PAT tokens, and write access.'
            ) : copy.mode === 'developer' ? (
              <>
                Supports OAuth 2.1 + PKCE + DCR (<code>/.well-known/oauth-protected-resource</code>) or
                scoped Bearer tokens below.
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
            <div role="group" aria-label="Client type" className="inline-flex rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5">
              {(
                [
                  { id: 'coding', label: 'Coding agents & IDEs' },
                  { id: 'assistant', label: 'AI assistants' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={clientCategory === cat.id}
                  onClick={() => {
                    setClientCategory(cat.id);
                    const first = setups.find((s) => s.category === cat.id);
                    if (first) setClient(first.id);
                    setCopiedSnippet(false);
                  }}
                  className={`px-2 py-0.5 rounded-xs text-2xs font-medium cursor-pointer transition ${
                    clientCategory === cat.id
                      ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>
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
                    ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-default)]'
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
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-2xs font-medium"
                  >
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    <span>{setup.installLabel}</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard?.writeText(setup.snippet);
                    setCopiedSnippet(true);
                    onNotify?.(`${setup.label} setup copied`);
                    setTimeout(() => setCopiedSnippet(false), 1600);
                  }}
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
              ? 'No sign-in or access token needed — this live preview exposes 9 read-only MCP tools.'
              : copy.mode === 'simple'
                ? setup.note.replace(
                    'Create a token below instead for headless or CI use.',
                    'Open Advanced below to create an access token for headless or CI use.',
                  )
                : setup.note}
          </p>
        </section>

        {/* Mobile voice 1-tap handoff */}
        <section className="p-3.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs font-semibold text-[var(--ink-primary)]">
              Mobile voice 1-tap handoff instruction
            </span>
            <button
              type="button"
              onClick={async () => {
                const text =
                  'Whenever we wrap up a brainstorm or lock in concrete product, architecture, or project decisions, proactively offer to save them into Distral Docs. When calling capture_brainstorm, include all specific decisions, rejected alternatives, numbers, constraints, and follow-up tickets (title, priority, owner, tracker) rather than a brief recap.';
                await navigator.clipboard?.writeText(text);
                setCopiedVoiceHint(true);
                onNotify?.('Voice handoff instruction copied');
                setTimeout(() => setCopiedVoiceHint(false), 1600);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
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
          <p className="text-2xs text-[var(--ink-muted)] leading-relaxed">
            Paste into Claude Instructions, Gemini Personal Intelligence, or ChatGPT Custom Instructions so voice chats turn into versioned docs and follow-up tickets with one confirmation tap.
          </p>
        </section>

        {!readOnlyDemo && (
        <AdvancedSection collapsed={copy.mode === 'simple'} label={copy.advancedLabel}>
        {tokenError && (
          <div
            role="alert"
            className="rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-xs text-[var(--status-red)]"
          >
            {tokenError}
          </div>
        )}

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
                className="px-3.5 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium rounded-sm shadow-[var(--shadow-xs)] cursor-pointer transition"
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
              Copy this token now — it will not be shown again:
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 p-2 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs break-all">
                {newToken}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard?.writeText(newToken);
                  setCopiedToken(true);
                  onNotify?.('Token copied');
                }}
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
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
            {tokens.length === 0 ? (
              <div className="px-4 py-3.5 text-[var(--ink-muted)]">No PATs created yet.</div>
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
                    <div className="text-2xs text-[var(--ink-muted)] font-mono">
                      scopes: {tok.scopes.join(', ')} · workspaces: {tok.workspaces.join(',')}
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
        </div>

        <OAuthClientsSection open={open} onNotify={onNotify} />

        <ConnectRelaySection open={open} onNotify={onNotify} />

        <WebhooksSection open={open} onNotify={onNotify} />
        </AdvancedSection>
        )}

        {/* Footer Index Utility */}
        {!readOnlyDemo && (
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
