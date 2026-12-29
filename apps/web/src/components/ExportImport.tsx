import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileArchive, KeyRound, Loader2, RotateCcw } from 'lucide-react';
import { api, ApiError, type ImportPlanPage, type ImportSession, type ImportSourceInfo } from '../api';
import { groupImportSources } from '../ui/extension-logic';
import { formatSpaceName } from '../ui/platform';

/**
 * Imports a whole export from another tool (a Notion workspace, an Obsidian
 * vault...) as one ZIP, or fetched from Notion or Confluence with the person's
 * token: upload or fetch, a dry run that lists every page and everything that
 * won't come along, then the import with progress.
 */

type Stage = 'pick' | 'uploading' | 'fetching' | 'planning' | 'planned' | 'running' | 'done' | 'failed';
type Method = 'zip' | 'notion' | 'confluence';

const METHODS: Array<{ id: Method; label: string }> = [
  { id: 'zip', label: 'Upload an export' },
  { id: 'notion', label: 'Notion token' },
  { id: 'confluence', label: 'Confluence token' },
];

const fieldClass =
  'w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none focus:border-[var(--accent)]';

const MAX_PAGES_SHOWN = 200;

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} bytes`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** A source path for people: Notion's 32-character ids left out. */
function shortPath(path: string): string {
  return path.replace(/ [0-9a-f]{32}(?=[/.]|$)/gi, '').replace(/_all(?=\.csv$)/, '');
}

/** Where a page goes, for people: `wiki/eng/home/setup.md` is in "Eng / Home". */
export function placeOf(path: string): string {
  return path.replace(/^wiki\//, '').split('/').slice(0, -1).map(formatSpaceName).join(' / ');
}

function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between text-xs text-[var(--ink-muted)]">
        <span>{label}</span>
        <span className="tabular">{pct}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden"
      >
        <div className="h-full bg-[var(--accent)] transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function ExportImport({
  workspace,
  onOpenPage,
  onImported,
  onNotify,
}: {
  workspace: string;
  onOpenPage: (path: string) => void;
  /** Called once pages exist, so the sidebar and page titles can refresh. */
  onImported?: (created: string[]) => void;
  onNotify?: (msg: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [sources, setSources] = useState<ImportSourceInfo[]>([]);
  const [maxBytes, setMaxBytes] = useState(0);
  const [source, setSource] = useState('auto');
  const [folder, setFolder] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [stage, setStage] = useState<Stage>('pick');
  const [session, setSession] = useState<ImportSession | null>(null);
  const [pages, setPages] = useState<ImportPlanPage[]>([]);
  const [uploaded, setUploaded] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const grouped = groupImportSources(sources, workspace.trim() || 'default');
  const [method, setMethod] = useState<Method>('zip');
  const [token, setToken] = useState('');
  const [site, setSite] = useState('');
  const [email, setEmail] = useState('');
  const [space, setSpace] = useState('');
  // Callbacks from the parent change on every render; the progress loop reads the latest ones.
  const callbacks = useRef({ onImported, onNotify });
  callbacks.current = { onImported, onNotify };

  useEffect(() => {
    api
      .importSources()
      .then((res) => {
        setSources(res.sources);
        setMaxBytes(res.max_bytes);
      })
      .catch(() => setSources([]));
  }, []);

  // While the server fetches from Notion or Confluence, follow it, then show the dry run.
  useEffect(() => {
    if (stage !== 'fetching' || !session) return;
    let stopped = false;
    let busyTick = false;
    const tick = async () => {
      if (busyTick) return;
      busyTick = true;
      try {
        const next = await api.getImportSession(session.id);
        if (stopped) return;
        setSession(next);
        if (next.state === 'uploaded') {
          stopped = true;
          setStage('planning');
          const plan = await api.planImportSession(next.id);
          setSession(plan.session);
          setPages(plan.pages);
          setStage('planned');
        } else if (next.state === 'failed') {
          stopped = true;
          setStage('failed');
          setError(next.error ?? 'The pages could not be fetched.');
        }
      } catch (err) {
        if (!stopped) {
          stopped = true;
          setStage('failed');
          setError(err instanceof ApiError ? err.message : 'Lost track of the fetch. Reload to check on it.');
        }
      } finally {
        busyTick = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [stage, session?.id]);

  // While the import runs, check its progress every second.
  useEffect(() => {
    if (stage !== 'running' || !session) return;
    let stopped = false;
    const tick = async () => {
      try {
        const next = await api.getImportSession(session.id);
        if (stopped) return;
        setSession(next);
        if (next.state === 'done') {
          setStage('done');
          callbacks.current.onImported?.(next.created);
          callbacks.current.onNotify?.(`Imported ${plural(next.created.length, 'page')}`);
        } else if (next.state === 'failed' || next.state === 'interrupted') {
          setStage('failed');
          setError(next.error ?? 'The import stopped before it finished.');
        }
      } catch (err) {
        if (!stopped) setError(err instanceof ApiError ? err.message : 'Lost track of the import. Reload to check on it.');
      }
    };
    const timer = window.setInterval(() => void tick(), 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [stage, session?.id]);

  function reset() {
    if (session && stage !== 'done') void api.cancelImportSession(session.id).catch(() => undefined);
    setToken('');
    setFile(null);
    setSession(null);
    setPages([]);
    setUploaded(0);
    setError(null);
    setStage('pick');
    if (inputRef.current) inputRef.current.value = '';
  }

  async function startDryRun() {
    if (!file) return;
    setError(null);
    if (maxBytes && file.size > maxBytes) {
      setError(`This export is ${formatBytes(file.size)}; this server takes exports up to ${formatBytes(maxBytes)}. Export a smaller part, such as one space or one top-level page.`);
      return;
    }
    try {
      setStage('uploading');
      let current = await api.createImportSession({
        workspace: workspace.trim() || 'default',
        filename: file.name,
        size: file.size,
        source,
        ...(folder.trim() ? { folder: folder.trim() } : {}),
      });
      setSession(current);
      for (let offset = 0; offset < file.size; offset += current.chunk_size) {
        const part = file.slice(offset, offset + current.chunk_size);
        current = await api.uploadImportPart(current.id, offset, part);
        setUploaded(current.received);
      }
      setStage('planning');
      const plan = await api.planImportSession(current.id);
      setSession(plan.session);
      setPages(plan.pages);
      setStage('planned');
    } catch (err) {
      setStage('failed');
      setError(err instanceof ApiError ? err.message : 'The export could not be read.');
    }
  }

  async function startFetch() {
    setError(null);
    const target = { workspace: workspace.trim() || 'default', token: token.trim(), ...(folder.trim() ? { folder: folder.trim() } : {}) };
    try {
      setStage('fetching');
      const started = await api.fetchImportFromApi(
        method === 'notion'
          ? { provider: 'notion', ...target }
          : { provider: 'confluence', ...target, site_url: site.trim(), email: email.trim(), space_key: space.trim() },
      );
      // The server has the token for this fetch; the page doesn't keep it.
      setToken('');
      setSession(started);
    } catch (err) {
      setStage('failed');
      setError(err instanceof ApiError ? err.message : 'The fetch could not start.');
    }
  }

  async function runImport() {
    if (!session) return;
    setError(null);
    try {
      setSession(await api.runImportSession(session.id));
      setStage('running');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The import could not start.');
    }
  }

  const report = session?.report ?? null;
  const notable = (report?.issues ?? []).filter((i) => i.kind !== 'info');
  const busy = stage === 'uploading' || stage === 'fetching' || stage === 'planning';
  const canFetch =
    token.trim().length > 0 && (method === 'notion' || (site.trim() !== '' && email.trim() !== '' && space.trim() !== ''));

  return (
    <section aria-labelledby="export-import-heading" className="space-y-5">
      <div>
        <h2 id="export-import-heading" className="text-base font-semibold text-[var(--ink-primary)]">
          Import from another tool
        </h2>
        <p className="mt-1 max-w-[70ch] text-sm text-[var(--ink-muted)]">
          Bring over a Notion workspace, a Confluence space, Google Docs, an Obsidian vault or a docs site, with its page tree, links and
          images.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-lg text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]">
          {error}
        </div>
      )}

      {(stage === 'pick' || busy || (stage === 'failed' && !report)) && (
        <div className="space-y-5">
          <div role="radiogroup" aria-label="How to import" className="inline-flex flex-wrap max-w-full p-0.5 rounded-sm bg-[var(--bg-subtle)]">
            {METHODS.map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={method === m.id}
                disabled={busy}
                onClick={() => {
                  setMethod(m.id);
                  setError(null);
                }}
                className={`px-2 sm:px-3 py-1.5 rounded-sm text-xs font-medium whitespace-nowrap cursor-pointer transition disabled:opacity-50 ${
                  method === m.id
                    ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {method === 'zip' && (
              <label className="space-y-1.5 text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">Comes from</span>
                <select
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  disabled={busy}
                  className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-default)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)]"
                >
                  <option value="auto">Recognise it for me</option>
                  {grouped.builtIn.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                  {grouped.fromExtensions.length > 0 && (
                    <optgroup label="From extensions">
                      {grouped.fromExtensions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
            )}
            <label className="space-y-1.5 text-xs">
              <span className="font-medium text-[var(--ink-secondary)]">Put it in a folder (optional)</span>
              <input
                type="text"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                disabled={busy}
                placeholder="e.g. from-notion"
                className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-default)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none focus:border-[var(--accent)]"
              />
            </label>
          </div>
          {method === 'zip' && (
            // Until they pick a tool: how to get the export most people come with.
            <p className="text-xs text-[var(--ink-muted)]">{sources.find((s) => s.id === (source === 'auto' ? 'notion' : source))?.hint}</p>
          )}

          {method !== 'zip' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (canFetch && !busy) void startFetch();
              }}
              className="p-5 rounded-lg bg-[var(--bg-subtle)] space-y-3"
            >
              <p className="text-xs text-[var(--ink-muted)]">
                {method === 'notion'
                  ? 'In Notion, create an internal integration (Settings → Connections → Develop or manage integrations), copy its secret, then share the pages to import with it: ••• → Connections → your integration.'
                  : 'Confluence Cloud only. Create an API token at id.atlassian.com → Security → API tokens. The import brings one space.'}{' '}
                The server uses the token for this fetch only and doesn’t keep it.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {method === 'confluence' && (
                  <>
                    <label className="space-y-1.5 text-xs">
                      <span className="font-medium text-[var(--ink-secondary)]">Site address</span>
                      <input type="url" value={site} onChange={(e) => setSite(e.target.value)} disabled={busy} placeholder="https://your-team.atlassian.net" className={fieldClass} />
                    </label>
                    <label className="space-y-1.5 text-xs">
                      <span className="font-medium text-[var(--ink-secondary)]">Space key</span>
                      <input type="text" value={space} onChange={(e) => setSpace(e.target.value)} disabled={busy} placeholder="ENG" className={`${fieldClass} font-mono`} />
                    </label>
                    <label className="space-y-1.5 text-xs">
                      <span className="font-medium text-[var(--ink-secondary)]">Atlassian account email</span>
                      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} autoComplete="username" className={fieldClass} />
                    </label>
                  </>
                )}
                <label className="space-y-1.5 text-xs">
                  <span className="font-medium text-[var(--ink-secondary)]">{method === 'notion' ? 'Integration secret' : 'API token'}</span>
                  <input
                    type="password"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    disabled={busy}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={method === 'notion' ? 'ntn_…' : ''}
                    className={`${fieldClass} font-mono`}
                  />
                </label>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={!canFetch || busy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm text-xs font-medium btn-lit disabled:opacity-50 cursor-pointer transition"
                >
                  <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                  Fetch and check what would be imported
                </button>
              </div>
            </form>
          )}

          {method === 'zip' && (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files[0];
                if (dropped && !busy) setFile(dropped);
              }}
              className="p-5 rounded-lg bg-[var(--bg-subtle)] flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <FileArchive className="w-5 h-5 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.5} aria-hidden="true" />
                <div className="min-w-0 text-xs">
                  {file ? (
                    <>
                      <div className="font-medium text-[var(--ink-primary)] truncate">{file.name}</div>
                      <div className="text-[var(--ink-muted)]">{formatBytes(file.size)}</div>
                    </>
                  ) : (
                    <>
                      <div className="font-medium text-[var(--ink-primary)]">Drop the export’s ZIP here</div>
                      <div className="text-[var(--ink-muted)]">
                        Zip a folder first if you have one.{maxBytes ? ` Up to ${formatBytes(maxBytes)}.` : ''}
                      </div>
                    </>
                  )}
                </div>
              </div>
              <input
                ref={inputRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => inputRef.current?.click()}
                  className="whitespace-nowrap px-3.5 py-1.5 rounded-sm text-xs font-medium bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--ink-primary)] border border-[var(--border-default)] disabled:opacity-50 cursor-pointer transition"
                >
                  {file ? 'Choose another' : 'Choose ZIP'}
                </button>
                <button
                  type="button"
                  disabled={!file || busy}
                  onClick={() => void startDryRun()}
                  className="px-3.5 py-1.5 rounded-sm text-xs font-medium btn-lit disabled:opacity-50 cursor-pointer transition"
                >
                  Check what would be imported
                </button>
              </div>
            </div>
          )}

          {stage === 'uploading' && file && <ProgressBar value={uploaded} max={file.size} label="Uploading" />}
          {stage === 'fetching' &&
            (session && session.progress.total > 0 ? (
              <ProgressBar
                value={session.progress.done}
                max={session.progress.total}
                label={`Fetched ${session.progress.done.toLocaleString()} of ${plural(session.progress.total, 'page')}`}
              />
            ) : (
              <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                Finding the pages…
              </div>
            ))}
          {stage === 'planning' && (
            <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)]">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              Reading the export…
            </div>
          )}
        </div>
      )}

      {report && (stage === 'planned' || stage === 'running' || stage === 'done' || stage === 'failed') && (
        <div className="space-y-4">
          <div className="p-5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-[var(--ink-primary)]">
                  {stage === 'done'
                    ? `Imported ${plural(session?.created.length ?? 0, 'page')} from ${report.sourceLabel}`
                    : `${report.sourceLabel}${session?.source === 'api-snapshot' ? '' : ' export'}, into ${formatSpaceName(report.workspace)}`}
                </div>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  {stage === 'planned' ? 'Nothing has been created yet.' : stage === 'running' ? 'Creating pages…' : session?.filename}
                </p>
              </div>
              <div className="flex gap-2">
                {stage === 'planned' && (
                  <button
                    type="button"
                    onClick={() => void runImport()}
                    className="px-4 py-2 rounded-sm text-xs font-medium btn-lit cursor-pointer transition"
                  >
                    Import {plural(report.pages, 'page')}
                  </button>
                )}
                {stage === 'done' && session?.created[0] && (
                  <button
                    type="button"
                    onClick={() => onOpenPage((pages.find((p) => session.created.includes(p.path)) ?? { path: session.created[0]! }).path)}
                    className="px-4 py-2 rounded-sm text-xs font-medium btn-lit cursor-pointer transition"
                  >
                    Open your pages
                  </button>
                )}
                {stage !== 'running' && (
                  <button
                    type="button"
                    onClick={reset}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-sm text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] text-[var(--ink-primary)] border border-[var(--border-subtle)] cursor-pointer transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    {stage === 'planned' ? 'Cancel' : 'Import another'}
                  </button>
                )}
              </div>
            </div>

            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                ['Pages', report.pages],
                ['Images', report.images],
                ['Links kept', report.linksRewritten],
                ['Needs a look', notable.length],
              ].map(([label, value]) => (
                <div key={label} className="p-3 rounded-sm bg-[var(--bg-subtle)]">
                  <dt className="text-[11px] text-[var(--ink-muted)]">{label}</dt>
                  <dd className="text-lg font-semibold tabular text-[var(--ink-primary)]">{Number(value).toLocaleString()}</dd>
                </div>
              ))}
            </dl>

            {stage === 'running' && session && (
              <ProgressBar value={session.progress.done} max={session.progress.total} label={`Created ${session.progress.done} of ${session.progress.total}`} />
            )}
          </div>

          {(stage === 'done' ? (session?.run_issues ?? []) : notable).length > 0 && (
            <details open={stage !== 'done'} className="rounded-lg border border-[var(--status-amber-border,var(--border-subtle))] bg-[var(--bg-card)]">
              <summary className="px-4 py-3 text-xs font-semibold text-[var(--ink-primary)] cursor-pointer flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-[var(--status-amber,var(--accent))]" aria-hidden="true" />
                {stage === 'done' ? 'Problems while importing' : 'What won’t come along as it is'}
              </summary>
              <ul className="px-4 pb-3 space-y-1.5 text-xs max-h-72 overflow-y-auto app-scroll">
                {(stage === 'done' ? (session?.run_issues ?? []) : notable).map((issue, i) => (
                  <li key={i} className="text-[var(--ink-secondary)]">
                    {issue.sourcePath && <span className="font-mono text-[var(--ink-muted)]">{shortPath(issue.sourcePath)}: </span>}
                    {issue.message}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
            <div className="px-4 py-2.5 text-xs font-semibold text-[var(--ink-secondary)] border-b border-[var(--border-subtle)]">
              {stage === 'done' ? 'Pages created' : 'Pages it will create'}
            </div>
            <ul className="divide-y divide-[var(--border-subtle)] max-h-96 overflow-y-auto app-scroll">
              {(stage === 'done' ? pages.filter((p) => session?.created.includes(p.path)) : pages).slice(0, MAX_PAGES_SHOWN).map((p) => (
                <li key={p.path} className="px-4 py-2 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    {stage === 'done' ? (
                      <button type="button" onClick={() => onOpenPage(p.path)} className="font-medium text-[var(--accent)] hover:underline cursor-pointer text-left">
                        {p.title}
                      </button>
                    ) : (
                      <span className="font-medium text-[var(--ink-primary)]">{p.title}</span>
                    )}
                    <div className="text-[11px] text-[var(--ink-muted)] truncate">{placeOf(p.path)}</div>
                  </div>
                  {stage === 'done' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-green)] shrink-0" aria-label="Created" />
                  ) : p.images > 0 ? (
                    <span className="text-[11px] text-[var(--ink-muted)] shrink-0">{plural(p.images, 'image')}</span>
                  ) : null}
                </li>
              ))}
            </ul>
            {pages.length > MAX_PAGES_SHOWN && (
              <div className="px-4 py-2 text-[11px] text-[var(--ink-muted)] border-t border-[var(--border-subtle)]">
                And {plural(pages.length - MAX_PAGES_SHOWN, 'more page')}.
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
