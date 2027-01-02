import { useEffect, useState } from 'react';
import { Copy, Check } from 'lucide-react';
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
  snippets?: {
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

/** An API operation from an OpenAPI file: what it takes, what it answers, and a request to copy. */
export function OpenApiReferenceBlock({ operation, endpointUrl }: { operation?: RenderedOpenApiOperation; endpointUrl?: string }) {
  const [fetched, setFetched] = useState<RenderedOpenApiOperation | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<'curl' | 'typescript' | 'python'>('curl');
  const [copied, setCopied] = useState(false);
  const loaded = operation ?? fetched;

  useEffect(() => {
    if (operation || !endpointUrl) return;
    let alive = true;
    setFetched(null);
    setFailed(false);
    fetch(endpointUrl)
      .then((res) => (res.ok ? (res.json() as Promise<RenderedOpenApiOperation>) : Promise.reject(new Error(String(res.status)))))
      .then((op) => alive && setFetched(op))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [operation, endpointUrl]);

  if (failed) {
    return (
      <p role="note" className="my-5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-4 text-xs text-[var(--ink-secondary)]">
        This API operation couldn’t be loaded. Check that its OpenAPI file is under docs/ and has the operation.
      </p>
    );
  }
  if (!loaded) return null;

  const method = loaded.method.toUpperCase();
  const badgeClass =
    METHOD_COLORS[method] ?? 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border-[var(--border-default)]';
  const snippet = loaded.snippets?.[tab];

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
            <span className="text-2xs text-[var(--ink-muted)] font-mono">{loaded.spec_version}</span>
          )}
        </div>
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

        {snippet && (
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
        )}
      </div>
    </section>
  );
}
