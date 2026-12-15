import { useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, RefreshCw, Trash2, X } from 'lucide-react';
import { api, type PatMetadata } from '../api';

export function TokensModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [tokens, setTokens] = useState<PatMetadata[]>([]);
  const [label, setLabel] = useState('claude-code');
  const [workspaces, setWorkspaces] = useState('*');
  const [writeScope, setWriteScope] = useState(true);
  const [taskPolicy, setTaskPolicy] = useState('coding-agent-docs');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [rebuildInfo, setRebuildInfo] = useState<string | null>(null);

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
      setRebuildInfo(null);
      refresh();
    }
  }, [open]);

  if (!open) return null;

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

  const mcpEndpoint = `${window.location.origin}/mcp`;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#FCFBF9] border border-[#E2E4E9] rounded-lg shadow-xl overflow-hidden max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[#E2E4E9] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm text-[#141517]">
            <KeyRound className="w-4 h-4 text-[#E60000]" />
            MCP Connection &amp; Scoped Access Tokens
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#6B7280] hover:text-[#141517] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-6 text-xs">
          <div className="p-3 bg-[#F4F5F7] border border-[#E2E4E9] rounded space-y-1">
            <div className="font-semibold text-[#141517]">Streamable HTTP MCP Endpoint</div>
            <div className="font-mono text-[11px] text-[#1D4ED8] break-all">{mcpEndpoint}</div>
            <div className="text-[#6B7280]">
              Supports OAuth 2.1 + PKCE + DCR (<code>/.well-known/oauth-protected-resource</code>) or scoped Bearer PATs below.
            </div>
          </div>

          <form onSubmit={handleCreate} className="space-y-3 border border-[#E2E4E9] p-4 rounded bg-white">
            <div className="font-semibold text-[#141517]">Mint Scoped Personal Access Token</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-[#4B5563] mb-1">Label</label>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  required
                  className="w-full px-2.5 py-1.5 border border-[#D1D5DB] rounded"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#4B5563] mb-1">Workspaces</label>
                <input
                  type="text"
                  value={workspaces}
                  onChange={(e) => setWorkspaces(e.target.value)}
                  placeholder="* or heimdall,default"
                  className="w-full px-2.5 py-1.5 border border-[#D1D5DB] rounded font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#4B5563] mb-1">Task Policy</label>
                <input
                  type="text"
                  value={taskPolicy}
                  onChange={(e) => setTaskPolicy(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-[#D1D5DB] rounded font-mono"
                />
              </div>
            </div>
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={writeScope}
                  onChange={(e) => setWriteScope(e.target.checked)}
                />
                <span>Grant <code>knowledge:write</code> (uncheck for read-only)</span>
              </label>
              <button
                type="submit"
                className="px-3.5 py-1.5 bg-[#141517] text-white font-medium rounded hover:bg-[#272A2E] cursor-pointer"
              >
                Create Token
              </button>
            </div>
          </form>

          {newToken && (
            <div className="p-3.5 bg-[#ECFDF5] border border-[#A7F3D0] rounded space-y-2">
              <div className="font-semibold text-[#065F46]">
                Copy this token now — it will not be shown again:
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 p-2 bg-white border border-[#A7F3D0] rounded font-mono text-[11px] break-all">
                  {newToken}
                </code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(newToken)}
                  className="px-2.5 py-2 bg-white border border-[#A7F3D0] rounded hover:bg-[#F0FDF4] cursor-pointer"
                  title="Copy token"
                >
                  <Copy className="w-3.5 h-3.5 text-[#065F46]" />
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="font-semibold text-[#141517]">Issued Tokens ({tokens.length})</div>
            <div className="divide-y divide-[#E2E4E9] border border-[#E2E4E9] rounded bg-white">
              {tokens.length === 0 ? (
                <div className="p-3 text-[#6B7280]">No PATs created yet.</div>
              ) : (
                tokens.map((tok) => (
                  <div key={tok.id} className="px-3 py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-[#141517]">
                        {tok.label}{' '}
                        {tok.revoked_at && (
                          <span className="text-[10px] text-[#991B1B] bg-[#FEF2F2] px-1.5 py-0.5 rounded">
                            revoked
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#6B7280] font-mono">
                        scopes: {tok.scopes.join(', ')} · ws: {tok.workspaces.join(',')}
                      </div>
                    </div>
                    {!tok.revoked_at && (
                      <button
                        type="button"
                        onClick={() => handleRevoke(tok.id)}
                        className="p-1.5 text-[#991B1B] hover:bg-[#FEF2F2] rounded cursor-pointer"
                        title="Revoke token"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="pt-2 border-t border-[#E2E4E9] flex items-center justify-between">
            <span className="text-[#6B7280]">
              {rebuildInfo || 'Derived SQLite FTS5 index can be rebuilt anytime from Git.'}
            </span>
            <button
              type="button"
              onClick={handleRebuild}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#F4F5F7] border border-[#E2E4E9] rounded hover:bg-[#EAECEF] font-medium cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Rebuild Index
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
