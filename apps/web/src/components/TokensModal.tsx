import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, KeyRound, RefreshCw, Trash2, X } from 'lucide-react';
import { api, type PatMetadata } from '../api';
import { useNativeDialog } from '../ui/platform';

export function TokensModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tokens, setTokens] = useState<PatMetadata[]>([]);
  const [label, setLabel] = useState('claude-code');
  const [workspaces, setWorkspaces] = useState('*');
  const [writeScope, setWriteScope] = useState(true);
  const [taskPolicy, setTaskPolicy] = useState('coding-agent-docs');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [rebuildInfo, setRebuildInfo] = useState<string | null>(null);

  useNativeDialog(dialogRef, open, onClose);

  async function refresh() {
    try {
      const res = await api.listTokens();
      setTokens(res.tokens);
    } catch {
      setTokens([]);
    }
  }

  useEffect(() => {
    if (open) {
      setNewToken(null);
      setCopied(false);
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
    const created = await api.createToken({
      label: label.trim(),
      scopes,
      workspaces: ws.length > 0 ? ws : ['*'],
      task_policy_id: taskPolicy.trim() || undefined,
    });
    setNewToken(created.token);
    setCopied(false);
    await refresh();
  }

  async function handleRevoke(id: string) {
    await api.revokeToken(id);
    await refresh();
  }

  async function handleRebuild() {
    const res = await api.rebuildIndex();
    setRebuildInfo(`Rebuilt index: ${res.indexedPages} wiki pages, ${res.indexedRaw} raw captures.`);
  }

  const mcpEndpoint = typeof window !== 'undefined' ? `${window.location.origin}/mcp` : '/mcp';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="tokens-dialog-title"
      className="swiss-dialog w-[min(42rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-[var(--rule-hairline)] bg-[var(--surface-mist)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <KeyRound className="w-4 h-4 text-[var(--signal-red)]" aria-hidden="true" />
          <h2 id="tokens-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
            MCP Endpoint &amp; Scoped Access Tokens
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close tokens dialog"
          className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 max-h-[75dvh] swiss-scroll scroll-shadow space-y-6 text-xs">
        <div className="p-3.5 bg-[var(--surface-margin)] border-l-2 border-[var(--ink-primary)] space-y-1">
          <div className="text-[10px] font-mono uppercase tracking-[0.08em] text-[var(--ink-muted)]">
            Streamable HTTP Endpoint
          </div>
          <div className="font-mono text-xs text-[var(--signal-cobalt)] break-all">
            {mcpEndpoint}
          </div>
          <div className="text-[var(--ink-secondary)]">
            Supports OAuth 2.1 + PKCE + DCR (<code>/.well-known/oauth-protected-resource</code>) or scoped Bearer PATs below.
          </div>
        </div>

        <form onSubmit={handleCreate} className="space-y-3 border border-[var(--rule-hairline)] p-4 bg-[var(--surface-sheet)]">
          <div className="font-semibold text-[var(--ink-primary)]">
            Mint Scoped Personal Access Token
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-[var(--ink-secondary)] mb-1">Label</label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
                className="w-full px-2.5 py-1.5 border border-[var(--rule-medium)] rounded-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--ink-secondary)] mb-1">
                Workspaces
              </label>
              <input
                type="text"
                value={workspaces}
                onChange={(e) => setWorkspaces(e.target.value)}
                placeholder="* or heimdall,default"
                className="w-full px-2.5 py-1.5 border border-[var(--rule-medium)] rounded-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--ink-secondary)] mb-1">
                Task Policy
              </label>
              <input
                type="text"
                value={taskPolicy}
                onChange={(e) => setTaskPolicy(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-[var(--rule-medium)] rounded-sm font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="flex items-center gap-2 cursor-pointer text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={writeScope}
                onChange={(e) => setWriteScope(e.target.checked)}
                className="accent-[var(--signal-cobalt)]"
              />
              <span>
                Grant <code>knowledge:write</code> (uncheck for read-only)
              </span>
            </label>
            <button
              type="submit"
              className="px-3.5 py-1.5 bg-[var(--ink-primary)] text-white font-medium rounded-sm hover:bg-[#262930] cursor-pointer"
            >
              Create Token
            </button>
          </div>
        </form>

        {newToken && (
          <div className="p-3.5 bg-[var(--signal-forest-soft)] border-l-2 border-[var(--signal-forest)] space-y-2">
            <div className="font-semibold text-[var(--signal-forest)]">
              Copy this token now — it will not be shown again:
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 p-2 bg-white border border-[var(--rule-hairline)] font-mono text-[11px] break-all">
                {newToken}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard?.writeText(newToken);
                  setCopied(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-2 bg-white border border-[var(--rule-hairline)] hover:border-[var(--rule-medium)] cursor-pointer text-[var(--signal-forest)] font-medium"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-[10px] font-mono uppercase tracking-[0.08em] text-[var(--ink-muted)]">
            Issued Tokens ({tokens.length})
          </div>
          <div className="divide-y divide-[var(--rule-hairline)] border-y border-[var(--rule-hairline)]">
            {tokens.length === 0 ? (
              <div className="py-3 text-[var(--ink-muted)]">No PATs created yet.</div>
            ) : (
              tokens.map((tok) => (
                <div key={tok.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--ink-primary)]">
                      {tok.label}{' '}
                      {tok.revoked_at && (
                        <span className="text-[10px] font-mono uppercase text-[#991B1B] bg-[#FEF2F2] px-1.5 py-0.5 ml-1">
                          revoked
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)] font-mono">
                      scopes: {tok.scopes.join(', ')} · ws: {tok.workspaces.join(',')}
                    </div>
                  </div>
                  {!tok.revoked_at && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(tok.id)}
                      className="p-1.5 text-[#991B1B] hover:bg-[#FEF2F2] rounded-sm cursor-pointer"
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

        <div className="pt-3 border-t border-[var(--rule-hairline)] flex flex-wrap items-center justify-between gap-2">
          <span className="text-[var(--ink-muted)]">
            {rebuildInfo || 'Derived SQLite FTS5 index can be rebuilt anytime from Git.'}
          </span>
          <button
            type="button"
            onClick={handleRebuild}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[var(--surface-mist)] border border-[var(--rule-hairline)] hover:border-[var(--rule-medium)] rounded-sm font-medium cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Rebuild Index</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
