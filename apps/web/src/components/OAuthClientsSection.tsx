import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Trash2 } from 'lucide-react';
import { api, ApiError, type OAuthClientMetadata, type OAuthEndpoints } from '../api';
import { copyText } from '../ui/platform';
import { OAUTH_CLIENT_PRESETS, parseRedirectUris, type OAuthClientPreset } from '../ui/oauth-client-presets';

const inputClass =
  'w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none';

/** Admin-only: create, list and delete OAuth clients for connectors that need a client ID and secret. */
export function OAuthClientsSection({ open, onNotify }: { open: boolean; onNotify?: (message: string) => void }) {
  const [clients, setClients] = useState<OAuthClientMetadata[]>([]);
  const [endpoints, setEndpoints] = useState<OAuthEndpoints | null>(null);
  const [hidden, setHidden] = useState(false);
  const [presetId, setPresetId] = useState<OAuthClientPreset['id']>('gemini-enterprise');
  const preset = OAUTH_CLIENT_PRESETS.find((p) => p.id === presetId)!;
  const [name, setName] = useState(preset.clientName);
  const [redirects, setRedirects] = useState(preset.redirectUris.join('\n'));
  const [created, setCreated] = useState<{ client: OAuthClientMetadata; secret: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const res = await api.listOAuthClients();
      setClients(res.clients);
      setEndpoints(res.endpoints);
      setHidden(false);
    } catch (err) {
      // Non-admins never see this section; the token list above already explains why.
      if (err instanceof ApiError && (err.status === 403 || err.status === 401)) setHidden(true);
      else setError(err instanceof Error ? err.message : 'Could not load OAuth clients.');
    }
  }

  useEffect(() => {
    if (open) {
      setCreated(null);
      setError(null);
      refresh();
    }
  }, [open]);

  function choosePreset(p: OAuthClientPreset) {
    setPresetId(p.id);
    setName(p.clientName);
    setRedirects(p.redirectUris.join('\n'));
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await api.createOAuthClient({ client_name: name.trim(), redirect_uris: parseRedirectUris(redirects) });
      setCreated({ client: res.client, secret: res.client_secret });
      setEndpoints(res.endpoints);
      setError(null);
      await refresh();
      onNotify?.('OAuth client created');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the OAuth client.');
    }
  }

  async function handleDelete(client: OAuthClientMetadata) {
    await api.deleteOAuthClient(client.client_id);
    if (created?.client.client_id === client.client_id) setCreated(null);
    await refresh();
    onNotify?.('OAuth client deleted');
  }

  async function copy(key: string, value: string) {
    if (!(await copyText(value))) {
      setCopied(null);
      setError('Could not copy. Select the text and copy it manually.');
      return;
    }
    setError(null);
    setCopied(key);
    setTimeout(() => setCopied((c) => (c === key ? null : c)), 1600);
  }

  if (hidden) return null;

  const fields: Array<[string, string]> = created && endpoints
    ? [
        ['MCP server URL', endpoints.mcp_url],
        ['Client ID', created.client.client_id],
        ['Client secret', created.secret],
        ['Authorization URL', endpoints.authorization_url],
        ['Token URL', endpoints.token_url],
        ['Scopes', endpoints.scopes],
      ]
    : [];

  return (
    <section aria-labelledby="oauth-clients-title" className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="oauth-clients-title" className="text-xs font-semibold text-[var(--ink-secondary)]">
          OAuth clients ({clients.length})
        </h3>
        <div role="tablist" aria-label="Connector" className="flex flex-wrap gap-1">
          {OAUTH_CLIENT_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === presetId}
              onClick={() => choosePreset(p)}
              className={`px-2 py-1 rounded-sm text-2xs font-medium border cursor-pointer transition ${
                p.id === presetId
                  ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                  : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-default)]'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <p className="text-2xs text-[var(--ink-muted)]">
        Claude, ChatGPT, Cursor and VS Code register themselves. Create a client here only for a connector that asks
        for a client ID and secret. {preset.note}
      </p>

      {error && (
        <div
          role="alert"
          className="rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-xs text-[var(--status-red)]"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleCreate} className="space-y-3 rounded-lg border border-[var(--border-subtle)] p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="oauth-client-name" className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
              Name
            </label>
            <input
              id="oauth-client-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={80}
              className={inputClass}
            />
          </div>
          <div>
            <label
              htmlFor="oauth-client-redirects"
              className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1"
            >
              Redirect URIs (one per line)
            </label>
            <textarea
              id="oauth-client-redirects"
              value={redirects}
              onChange={(e) => setRedirects(e.target.value)}
              required
              rows={2}
              placeholder="https://…"
              className={`${inputClass} font-mono text-2xs`}
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            className="px-3.5 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium rounded-sm shadow-[var(--shadow-xs)] cursor-pointer transition"
          >
            Create OAuth client
          </button>
        </div>
      </form>

      {created && (
        <div className="p-3.5 rounded-lg bg-[var(--status-green-bg)] border border-[var(--status-green-border)] space-y-2">
          <div className="font-semibold text-[var(--status-green)]">
            Copy the client secret now. It will not be shown again.
          </div>
          <dl className="grid grid-cols-[max-content_1fr_auto] items-center gap-x-2 gap-y-1.5">
            {fields.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-2xs font-medium text-[var(--ink-secondary)]">{label}</dt>
                <dd className="min-w-0">
                  <code className="block p-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs break-all">
                    {value}
                  </code>
                </dd>
                <button
                  type="button"
                  onClick={() => copy(label, value)}
                  aria-label={`Copy ${label}`}
                  className="p-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] cursor-pointer text-[var(--status-green)]"
                >
                  {copied === label ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>
            ))}
          </dl>
        </div>
      )}

      <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        {clients.length === 0 ? (
          <div className="px-4 py-3.5 text-[var(--ink-muted)]">No OAuth clients created yet.</div>
        ) : (
          clients.map((cl) => (
            <div
              key={cl.client_id}
              className="px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] transition-colors"
            >
              <div className="min-w-0">
                <div className="font-medium text-[var(--ink-primary)]">{cl.client_name}</div>
                <div className="text-2xs text-[var(--ink-muted)] font-mono break-all">
                  {cl.client_id} · {cl.redirect_uris.join(', ')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleDelete(cl)}
                className="p-1.5 text-[var(--status-red)] hover:bg-[var(--status-red-bg)] rounded-sm cursor-pointer transition"
                title="Delete client"
                aria-label={`Delete ${cl.client_name}`}
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
