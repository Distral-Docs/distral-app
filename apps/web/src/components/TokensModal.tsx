import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, KeyRound, RefreshCw, Trash2, X } from 'lucide-react';
import { api, ApiError, type PatMetadata } from '../api';
import { useNativeDialog } from '../ui/platform';

export function TokensModal({
  open,
  onClose,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tokens, setTokens] = useState<PatMetadata[]>([]);
  const [label, setLabel] = useState('claude-code');
  const [workspaces, setWorkspaces] = useState('*');
  const [writeScope, setWriteScope] = useState(true);
  const [taskPolicy, setTaskPolicy] = useState('coding-agent-docs');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);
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
      setRebuildInfo(null);
      refresh();
    }
  }, [open]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    const scopes = writeScope ? ['knowledge:read', 'knowledge:write'] : ['knowledge:read'];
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

  const mcpEndpoint = typeof window !== 'undefined' ? `${window.location.origin}/mcp` : '/mcp';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="tokens-dialog-title"
      className="app-dialog w-[min(42rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
            <KeyRound className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <h2 id="tokens-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
              MCP &amp; API Keys
            </h2>
            <p className="text-[11.5px] text-[var(--ink-muted)]">
              Connect coding assistants and manage scoped personal access tokens
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close tokens dialog"
          className="p-1.5 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 max-h-[75dvh] overflow-y-auto app-scroll space-y-5 text-xs bg-[var(--bg-card)]">
        {/* MCP Endpoint */}
        <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold text-[var(--ink-primary)]">
              Streamable HTTP MCP Endpoint
            </span>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard?.writeText(mcpEndpoint);
                setCopiedEndpoint(true);
                onNotify?.('MCP endpoint copied');
                setTimeout(() => setCopiedEndpoint(false), 1600);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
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
          <div className="text-[11.5px] text-[var(--ink-muted)]">
            Supports OAuth 2.1 + PKCE + DCR (<code>/.well-known/oauth-protected-resource</code>) or
            scoped Bearer tokens below.
          </div>
        </div>

        {tokenError && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-[12px] text-[var(--status-red)]"
          >
            {tokenError}
          </div>
        )}

        {/* Token Minter */}
        <form
          onSubmit={handleCreate}
          className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] p-4 bg-[var(--bg-card)]"
        >
          <div className="font-semibold text-[13px] text-[var(--ink-primary)]">
            Create Personal Access Token
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11.5px] font-medium text-[var(--ink-secondary)] mb-1">
                Label
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
                className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-lg focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium text-[var(--ink-secondary)] mb-1">
                Workspaces
              </label>
              <input
                type="text"
                value={workspaces}
                onChange={(e) => setWorkspaces(e.target.value)}
                placeholder="* or distral,default"
                className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-lg font-mono focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium text-[var(--ink-secondary)] mb-1">
                Task Policy
              </label>
              <input
                type="text"
                value={taskPolicy}
                onChange={(e) => setTaskPolicy(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-lg font-mono focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="flex items-center gap-2 cursor-pointer text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={writeScope}
                onChange={(e) => setWriteScope(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>
                Grant <code>knowledge:write</code> (uncheck for read-only)
              </span>
            </label>
            <button
              type="submit"
              className="px-3.5 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium rounded-[7px] shadow-[var(--shadow-xs)] cursor-pointer transition"
            >
              Create Token
            </button>
          </div>
        </form>

        {newToken && (
          <div className="p-3.5 rounded-xl bg-[var(--status-green-bg)] border border-[var(--status-green-border)] space-y-2">
            <div className="font-semibold text-[var(--status-green)]">
              Copy this token now — it will not be shown again:
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 p-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-[11px] break-all">
                {newToken}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard?.writeText(newToken);
                  setCopiedToken(true);
                  onNotify?.('Token copied');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] cursor-pointer text-[var(--status-green)] font-medium"
              >
                {copiedToken ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedToken ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Issued Tokens */}
        <div className="space-y-2">
          <div className="text-[12px] font-semibold text-[var(--ink-secondary)]">
            Issued tokens ({tokens.length})
          </div>
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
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
                        <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded-full text-[var(--status-red)] bg-[var(--status-red-bg)]">
                          Revoked
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)] font-mono">
                      scopes: {tok.scopes.join(', ')} · workspaces: {tok.workspaces.join(',')}
                    </div>
                  </div>
                  {!tok.revoked_at && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(tok.id)}
                      className="p-1.5 text-[var(--status-red)] hover:bg-[var(--status-red-bg)] rounded-md cursor-pointer transition"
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

        {/* Footer Index Utility */}
        <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
          <span className="text-[var(--ink-muted)]">
            {rebuildInfo || 'Rebuild the SQLite FTS5 search index anytime from Git.'}
          </span>
          <button
            type="button"
            onClick={handleRebuild}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-[7px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer transition"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Rebuild Index</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
