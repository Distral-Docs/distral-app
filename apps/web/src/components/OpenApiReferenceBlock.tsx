import { useEffect, useState } from 'react';
import { Play, Loader2, Copy, Check } from 'lucide-react';
import { copyText } from '../ui/platform';

export interface OpenApiParameter {
  name: string;
  in: string;
  required: boolean;
  description?: string;
  type: string;
  example?: unknown;
}

export interface OpenApiSchemaField {
  name: string;
  type: string;
  required: boolean;
  description?: string;
  enum?: unknown[];
  example?: unknown;
}

export interface OpenApiResponse {
  status: string;
  description?: string;
  content_type?: string;
  fields: OpenApiSchemaField[];
  example?: unknown;
}

export interface RenderedOpenApiOperation {
  spec_format: 'openapi' | 'asyncapi';
  spec_title: string;
  spec_version: string;
  base_url: string;
  method: string;
  path: string;
  operation_id?: string;
  summary?: string;
  description?: string;
  tags: string[];
  parameters: OpenApiParameter[];
  request_body?: {
    required: boolean;
    content_type: string;
    description?: string;
    fields: OpenApiSchemaField[];
    example?: unknown;
  };
  responses: OpenApiResponse[];
  snippets: {
    curl: string;
    typescript: string;
    python: string;
  };
}

const METHOD_COLORS: Record<string, string> = {
  GET: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  POST: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
  PUT: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  PATCH: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
  DELETE: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30',
};

function interpolatePath(template: string, values: Record<string, string>): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const val = values[name]?.trim();
    return val ? encodeURIComponent(val) : `{${name}}`;
  });
}

/**
 * Deterministic OpenAPI/AsyncAPI reference block with language snippet tabs
 * and a purely client-side browser "Try It" playground (`window.fetch` directly
 * from the reader's browser — never proxied through the Distral server).
 */
export function OpenApiReferenceBlock({
  operation,
  endpointUrl,
}: {
  operation?: RenderedOpenApiOperation;
  endpointUrl?: string;
}) {
  const [loaded, setLoaded] = useState<RenderedOpenApiOperation | null>(operation ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<'curl' | 'typescript' | 'python'>('curl');
  const [copied, setCopied] = useState(false);

  const [baseUrl, setBaseUrl] = useState(operation?.base_url ?? '');
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [authHeader, setAuthHeader] = useState('');
  const [bodyText, setBodyText] = useState(
    operation?.request_body?.example !== undefined
      ? JSON.stringify(operation.request_body.example, null, 2)
      : '',
  );
  const [tryOpen, setTryOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [tryResult, setTryResult] = useState<{ status: number; statusText: string; body: string } | { error: string } | null>(null);

  useEffect(() => {
    if (operation) {
      setLoaded(operation);
      setBaseUrl(operation.base_url);
      if (operation.request_body?.example !== undefined) {
        setBodyText(JSON.stringify(operation.request_body.example, null, 2));
      }
      return;
    }
    if (!endpointUrl) return;
    let alive = true;
    fetch(endpointUrl)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load OpenAPI operation (${res.status})`);
        return (await res.json()) as RenderedOpenApiOperation;
      })
      .then((op) => {
        if (!alive) return;
        setLoaded(op);
        setBaseUrl(op.base_url);
        if (op.request_body?.example !== undefined) {
          setBodyText(JSON.stringify(op.request_body.example, null, 2));
        }
        setLoadError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load operation');
      });
    return () => {
      alive = false;
    };
  }, [operation, endpointUrl]);

  if (loadError) {
    return (
      <div className="my-5 rounded-lg border border-[var(--status-red-border)] bg-[var(--status-red-bg)] p-4 text-xs text-[var(--status-red)]">
        {loadError}
      </div>
    );
  }
  if (!loaded) return null;

  const method = loaded.method.toUpperCase();
  const badgeClass =
    METHOD_COLORS[method] ?? 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border-[var(--border-default)]';
  const snippet = loaded.snippets[tab];

  async function runTryIt() {
    setSending(true);
    setTryResult(null);
    try {
      const origin = (baseUrl || loaded!.base_url).replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(origin)) {
        throw new Error('Base URL must start with http:// or https://');
      }
      const pathParams: Record<string, string> = {};
      const query = new URLSearchParams();
      const headers: Record<string, string> = {};
      for (const p of loaded!.parameters) {
        const val = paramValues[p.name] ?? '';
        if (!val) continue;
        if (p.in === 'path') pathParams[p.name] = val;
        else if (p.in === 'query') query.set(p.name, val);
        else if (p.in === 'header') headers[p.name] = val;
      }
      if (authHeader.trim()) headers['authorization'] = authHeader.trim();
      const urlPath = interpolatePath(loaded!.path, pathParams);
      const qs = query.toString();
      const fullUrl = `${origin}${urlPath}${qs ? `?${qs}` : ''}`;

      const hasBody = !['GET', 'HEAD'].includes(method) && bodyText.trim().length > 0;
      if (hasBody && loaded!.request_body?.content_type) {
        headers['content-type'] = loaded!.request_body.content_type;
      }
      const res = await window.fetch(fullUrl, {
        method,
        headers,
        body: hasBody ? bodyText : undefined,
      });
      const text = await res.text();
      setTryResult({ status: res.status, statusText: res.statusText, body: text.slice(0, 16_000) });
    } catch (err) {
      setTryResult({ error: err instanceof Error ? err.message : 'Request failed (check CORS or URL)' });
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      aria-label={`${method} ${loaded.path} API reference`}
      className="my-6 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-subtle)]">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className={`px-2 py-0.5 text-2xs font-mono font-semibold rounded border ${badgeClass}`}>
            {method}
          </span>
          <code className="text-sm font-mono text-[var(--ink-primary)] truncate">{loaded.path}</code>
          {loaded.spec_version && (
            <span className="text-2xs text-[var(--ink-muted)] font-mono">v{loaded.spec_version}</span>
          )}
        </div>
        {loaded.spec_format === 'openapi' && (
          <button
            type="button"
            onClick={() => setTryOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-xs font-medium btn-lit cursor-pointer"
          >
            <Play className="w-3 h-3" aria-hidden="true" />
            <span>{tryOpen ? 'Hide Try It' : 'Try It'}</span>
          </button>
        )}
      </div>

      <div className="p-4 space-y-4">
        {(loaded.summary || loaded.description) && (
          <div className="space-y-1">
            {loaded.summary && <h3 className="text-sm font-semibold text-[var(--ink-primary)]">{loaded.summary}</h3>}
            {loaded.description && <p className="text-xs text-[var(--ink-secondary)]">{loaded.description}</p>}
          </div>
        )}

        {loaded.parameters.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)] mb-2">Parameters</h4>
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-md">
              {loaded.parameters.map((p) => (
                <div key={`${p.in}:${p.name}`} className="px-3 py-2 text-xs flex flex-wrap items-baseline gap-2">
                  <code className="font-mono font-semibold text-[var(--ink-primary)]">{p.name}</code>
                  <span className="text-2xs px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)] font-mono">
                    {p.in} · {p.type}
                  </span>
                  {p.required && <span className="text-2xs text-[var(--status-red)] font-medium">required</span>}
                  {p.description && <span className="text-[var(--ink-secondary)]">{p.description}</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        {loaded.request_body && loaded.request_body.fields.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)] mb-2">
              Request Body <span className="font-mono lowercase">({loaded.request_body.content_type})</span>
            </h4>
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-md">
              {loaded.request_body.fields.map((f) => (
                <div key={f.name} className="px-3 py-2 text-xs flex flex-wrap items-baseline gap-2">
                  <code className="font-mono font-semibold text-[var(--ink-primary)]">{f.name}</code>
                  <span className="text-2xs font-mono text-[var(--ink-muted)]">{f.type}</span>
                  {f.required && <span className="text-2xs text-[var(--status-red)] font-medium">required</span>}
                  {f.description && <span className="text-[var(--ink-secondary)]">{f.description}</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        {loaded.responses.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)] mb-2">Responses</h4>
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-md">
              {loaded.responses.map((r) => (
                <div key={r.status} className="px-3 py-2 text-xs space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-[var(--ink-primary)]">{r.status}</span>
                    {r.description && <span className="text-[var(--ink-secondary)]">{r.description}</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-md border border-[var(--code-border)] bg-[var(--code-bg)] overflow-hidden">
          <div className="flex items-center justify-between px-3 py-1.5 bg-[var(--code-header-bg)] border-b border-[var(--code-border)]">
            <div className="flex gap-1">
              {(['curl', 'typescript', 'python'] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setTab(lang)}
                  className={`px-2 py-0.5 text-2xs font-mono rounded-sm cursor-pointer ${
                    tab === lang
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] font-semibold'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {lang === 'curl' ? 'cURL' : lang === 'typescript' ? 'TypeScript' : 'Python'}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={async () => {
                if (await copyText(snippet)) {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }
              }}
              className="inline-flex items-center gap-1 text-2xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3 text-[var(--status-green)]" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="!my-0 !border-0 p-3 text-xs font-mono text-[var(--code-ink)] overflow-x-auto app-scroll">
            <code>{snippet}</code>
          </pre>
        </div>

        {tryOpen && loaded.spec_format === 'openapi' && (
          <div className="rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5 space-y-3">
            <p className="text-2xs text-[var(--ink-muted)]">
              Requests run directly from your browser via <code>fetch()</code> and never pass through the Distral server.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="text-2xs text-[var(--ink-secondary)] space-y-1 block">
                <span>Base URL</span>
                <input
                  type="url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.example.com"
                  className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)]"
                />
              </label>
              <label className="text-2xs text-[var(--ink-secondary)] space-y-1 block">
                <span>Authorization header</span>
                <input
                  type="text"
                  value={authHeader}
                  onChange={(e) => setAuthHeader(e.target.value)}
                  placeholder="Bearer <token>"
                  className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)]"
                />
              </label>
            </div>
            {loaded.parameters.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {loaded.parameters.map((p) => (
                  <label key={`input:${p.in}:${p.name}`} className="text-2xs text-[var(--ink-secondary)] space-y-1 block">
                    <span>
                      {p.name} ({p.in})
                    </span>
                    <input
                      type="text"
                      value={paramValues[p.name] ?? ''}
                      onChange={(e) => setParamValues((prev) => ({ ...prev, [p.name]: e.target.value }))}
                      placeholder={p.example !== undefined ? String(p.example) : p.type}
                      className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)]"
                    />
                  </label>
                ))}
              </div>
            )}
            {!['GET', 'HEAD'].includes(method) && (
              <label className="text-2xs text-[var(--ink-secondary)] space-y-1 block">
                <span>Request Body</span>
                <textarea
                  rows={5}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)]"
                />
              </label>
            )}
            <button
              type="button"
              disabled={sending}
              onClick={() => void runTryIt()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-xs font-medium btn-lit disabled:opacity-50 cursor-pointer"
            >
              {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              <span>{sending ? 'Sending…' : 'Send request'}</span>
            </button>
            {tryResult && (
              <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5 text-xs font-mono overflow-x-auto">
                {'error' in tryResult ? (
                  <span className="text-[var(--status-red)]">{tryResult.error}</span>
                ) : (
                  <>
                    <div className="font-semibold text-[var(--ink-primary)] mb-1">
                      HTTP {tryResult.status} {tryResult.statusText}
                    </div>
                    <pre className="!my-0 text-2xs text-[var(--ink-secondary)] whitespace-pre-wrap">{tryResult.body}</pre>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
