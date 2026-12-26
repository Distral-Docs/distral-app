import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronRight,
  FileText,
  FileUp,
  GitMerge,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  api,
  ApiError,
  type AnalyzedImportItem,
  type ImportExecuteItem,
  type ImportExecuteResult,
} from '../api';
import type { ThemeMode } from '../ui/platform';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ExportImport } from './ExportImport';
import { ErrorRecoveryBanner } from './UiStates';
import { formatSpaceName } from '../ui/platform';
import { slugifySpace } from '../ui/page-templates';

interface StagedDoc {
  filename: string;
  content: string;
  format?: 'auto' | 'markdown' | 'html';
}

const SAMPLE_CONFLUENCE_EXPORT: StagedDoc[] = [
  {
    filename: 'oauth-pkce-onboarding-rfc.md',
    content: `# OAuth 2.1 PKCE Client Onboarding RFC

Clients connecting to Distral Docs over Streamable HTTP authenticate via OAuth 2.1 Authorization Code + PKCE or scoped Personal Access Tokens. Dynamic Client Registration mints client credentials scoped strictly to authorized workspaces.

## Security Guarantees

- Audience-bound JWT tokens ensure tokens minted for other services cannot replay against \`/mcp\`.
- Read-only agents cannot invoke \`knowledge_propose\` or commit routes.
- Workspace ACLs enforce least-privilege read/write boundaries at every tool boundary.`,
  },
  {
    filename: 'distral-docs-architecture-notes.html',
    content: `<h1>Distral Docs Architecture</h1>
<p>Canonical engineering notes covering Distral Docs Architecture, MCP Ingress via Streamable HTTP + OAuth 2.1 PKCE, Git + YAML Frontmatter canon, and the SQLite WAL + FTS5 search index rebuildable anytime from Git.</p>
<h2>Key Guarantees</h2>
<ul>
  <li>Optimistic concurrency prevents silent overwrites across concurrent AI coding agents.</li>
  <li>Human-locked sections require explicit human review before merging conflicting updates.</li>
</ul>`,
  },
  {
    filename: 'legacy-soap-migration-deprecated-2021.md',
    content: `# Deprecated Legacy SOAP Bridge

Deprecated in 2021. Do not use this endpoint. Superseded by REST and MCP.`,
  },
];

export function ImportTriage({
  defaultWorkspace,
  spaces = ['default'],
  theme,
  onExecuted,
  onOpenPage,
  onOpenActivity,
  onNotify,
}: {
  defaultWorkspace: string;
  spaces?: string[];
  theme: ThemeMode;
  onExecuted: (result: ImportExecuteResult) => void;
  onOpenPage: (path: string) => void;
  onOpenActivity: () => void;
  onNotify?: (msg: string) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<'intake' | 'triage' | 'done'>('intake');
  const [workspace, setWorkspace] = useState(defaultWorkspace || 'default');
  const [customSpaceMode, setCustomSpaceMode] = useState(false);
  const availableSpaces = Array.from(new Set([...spaces, workspace || 'default'])).sort((a, b) =>
    a.localeCompare(b),
  );
  const [staged, setStaged] = useState<StagedDoc[]>([]);
  const [pasteName, setPasteName] = useState('notes.md');
  const [pasteBody, setPasteBody] = useState('');
  const [analyzed, setAnalyzed] = useState<AnalyzedImportItem[]>([]);
  const [actions, setActions] = useState<Record<string, ImportExecuteItem['action']>>({});
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ImportExecuteResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleFilesSelected(files: FileList | null) {
    if (!files || files.length === 0) return;
    const loaded: StagedDoc[] = [];
    for (const file of Array.from(files)) {
      const content = await file.text();
      if (content.trim()) {
        loaded.push({ filename: file.name, content, format: 'auto' });
      }
    }
    setStaged((prev) => [...prev, ...loaded]);
  }

  function addPastedDoc() {
    if (!pasteBody.trim()) return;
    setStaged((prev) => [
      ...prev,
      {
        filename: pasteName.trim() || `pasted-${prev.length + 1}.md`,
        content: pasteBody.trim(),
        format: 'auto',
      },
    ]);
    setPasteBody('');
  }

  async function runAnalyze(docsOverride?: StagedDoc[]) {
    const docs = docsOverride ?? staged;
    if (docs.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.analyzeImport({
        workspace: slugifySpace(workspace),
        documents: docs,
      });
      setAnalyzed(res.items);
      const nextActions: Record<string, ImportExecuteItem['action']> = {};
      const nextTargets: Record<string, string> = {};
      for (const item of res.items) {
        nextActions[item.id] = item.suggested_action === 'zombie' ? 'skip' : item.suggested_action;
        nextTargets[item.id] = item.suggested_path;
      }
      setActions(nextActions);
      setTargets(nextTargets);
      setStage('triage');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to analyze documents');
    } finally {
      setBusy(false);
    }
  }

  async function analyzePastedNow() {
    if (!pasteBody.trim()) return;
    const nextDoc: StagedDoc = {
      filename: pasteName.trim() || `pasted-${staged.length + 1}.md`,
      content: pasteBody.trim(),
      format: 'auto',
    };
    const nextDocs = [...staged, nextDoc];
    setStaged(nextDocs);
    setPasteBody('');
    await runAnalyze(nextDocs);
  }

  async function runExecute() {
    setBusy(true);
    setError(null);
    try {
      const payload: ImportExecuteItem[] = analyzed.map((item) => ({
        title: item.title,
        markdown: item.markdown,
        action: actions[item.id] ?? 'skip',
        target_path: targets[item.id] ?? item.suggested_path,
        page_type: item.recommended_page_type,
        tags: item.tags,
      }));
      const res = await api.executeImport({
        workspace: workspace.trim() || 'default',
        items: payload,
      });
      setResult(res);
      setStage('done');
      onNotify?.('Import triage executed');
      onExecuted(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to execute import plan');
    } finally {
      setBusy(false);
    }
  }

  const countAction = (act: ImportExecuteItem['action']) =>
    analyzed.filter((i) => actions[i.id] === act).length;

  return (
    <div className="max-w-4xl mx-auto px-6 sm:px-10 py-9 space-y-7">
      {/* Header */}
      <header className="pb-5 border-b border-[var(--border-subtle)] flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 mb-1.5">
            <span className="space-tag">
              Import
            </span>
            <span className="text-xs text-[var(--ink-muted)]">60-Second Escape Flow</span>
          </div>
          <h1
            id="import-heading"
            tabIndex={-1}
            className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)] focus:outline-none"
          >
            Import
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            Bring a whole wiki over from another tool, or sort a few documents into fresh canon, merges with existing pages (N → 1), and stale zombies.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs">
          <span className="font-medium text-[var(--ink-muted)]">Target space</span>
          {customSpaceMode ? (
            <input
              type="text"
              value={workspace}
              onChange={(e) => setWorkspace(e.target.value)}
              onBlur={() => {
                if (!workspace.trim()) setWorkspace('default');
              }}
              aria-label="New target space name"
              placeholder="e.g. product"
              className="w-28 bg-transparent font-mono text-[var(--ink-primary)] focus:outline-none"
            />
          ) : (
            <select
              value={workspace}
              aria-label="Target space"
              onChange={(e) => {
                if (e.target.value === '__new__') {
                  setCustomSpaceMode(true);
                  setWorkspace('');
                } else {
                  setWorkspace(e.target.value);
                }
              }}
              className="bg-transparent font-medium text-[var(--ink-primary)] focus:outline-none cursor-pointer"
            >
              {availableSpaces.map((sp) => (
                <option key={sp} value={sp}>
                  {formatSpaceName(sp)}
                </option>
              ))}
              <option value="__new__">+ New space…</option>
            </select>
          )}
        </div>
      </header>

      {error && (
        <ErrorRecoveryBanner
          message={error}
          onRetry={
            stage === 'intake' && staged.length > 0
              ? () => void runAnalyze()
              : stage === 'triage'
                ? () => void runExecute()
                : undefined
          }
          retryLabel={stage === 'triage' ? 'Retry import' : 'Retry analysis'}
        />
      )}

      {/* Whole exports from other tools */}
      {stage === 'intake' && (
        <ExportImport
          workspace={workspace}
          onOpenPage={onOpenPage}
          onImported={(created) => onExecuted({ created, proposals_created: [], archived: [], skipped: 0 })}
          {...(onNotify ? { onNotify } : {})}
        />
      )}

      {/* Stage 1: Intake */}
      {stage === 'intake' && (
        <div className="space-y-6">
          <div className="pt-6 border-t border-[var(--border-subtle)]">
            <h2 className="text-sm font-semibold text-[var(--ink-primary)]">Sort a few documents</h2>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              Single Markdown or HTML files are checked against your existing pages before anything is created.
            </p>
          </div>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void handleFilesSelected(e.dataTransfer.files);
            }}
            className="p-7 rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-sidebar)] text-center space-y-3"
          >
            <div className="w-10 h-10 mx-auto rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <FileUp className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <div className="text-sm font-semibold text-[var(--ink-primary)]">
                Drop Markdown or HTML files here
              </div>
              <p className="mt-1 text-xs text-[var(--ink-muted)]">
                Supports <code>.md</code>, <code>.markdown</code>, <code>.html</code>, and <code>.txt</code> files up to 50 documents per batch.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".md,.markdown,.html,.htm,.txt"
                onChange={(e) => void handleFilesSelected(e.target.files)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-1.5 rounded-sm text-xs font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] cursor-pointer transition"
              >
                Choose files
              </button>
              <button
                type="button"
                onClick={() => setStaged(SAMPLE_CONFLUENCE_EXPORT)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] text-[var(--ink-primary)] border border-[var(--border-subtle)] cursor-pointer transition"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                <span>Load sample Confluence export</span>
              </button>
            </div>
          </div>

          {/* Quick Paste Snippet */}
          <div className="p-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ink-primary)]">
                Or paste a document snippet
              </span>
              <input
                type="text"
                value={pasteName}
                onChange={(e) => setPasteName(e.target.value)}
                placeholder="filename.md or export.html"
                className="px-2.5 py-1 text-xs font-mono rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:outline-none w-48"
              />
            </div>
            <textarea
              value={pasteBody}
              onChange={(e) => setPasteBody(e.target.value)}
              rows={4}
              placeholder="Paste Confluence HTML or Markdown text here…"
              className="w-full p-3 text-xs font-mono rounded-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={!pasteBody.trim() || busy}
                onClick={addPastedDoc}
                className="px-3 py-1.5 rounded-sm text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] text-[var(--ink-primary)] disabled:opacity-45 cursor-pointer"
              >
                Add to batch
              </button>
              <button
                type="button"
                disabled={!pasteBody.trim() || busy}
                onClick={() => void analyzePastedNow()}
                className="px-3.5 py-1.5 rounded-sm text-xs font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] disabled:opacity-45 cursor-pointer"
              >
                {busy ? 'Analyzing…' : 'Analyze pasted text'}
              </button>
            </div>
          </div>

          {/* Staged Queue */}
          {staged.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--ink-secondary)]">
                  Staged batch ({staged.length} files)
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAnalyze()}
                  className="px-4 py-2 rounded-sm text-xs font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 shadow-[var(--shadow-xs)] cursor-pointer transition"
                >
                  {busy ? 'Analyzing…' : 'Analyze & Classify'}
                </button>
              </div>
              <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg bg-[var(--bg-card)] overflow-hidden">
                {staged.map((doc, i) => (
                  <div key={`${doc.filename}-${i}`} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                      <span className="font-mono font-medium text-[var(--ink-primary)] truncate">
                        {doc.filename}
                      </span>
                      <span className="text-[var(--ink-muted)] tabular shrink-0">
                        {doc.content.length} chars
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStaged((prev) => prev.filter((_, idx) => idx !== i))}
                      aria-label={`Remove ${doc.filename}`}
                      className="p-1 text-[var(--ink-faint)] hover:text-[var(--status-red)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stage 2: 60-Second Triage Board */}
      {stage === 'triage' && (
        <div className="space-y-5">
          {/* How many documents land in each bucket */}
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px rounded-lg border border-[var(--border-subtle)] bg-[var(--border-subtle)] shadow-[var(--shadow-xs)] overflow-hidden text-xs">
            {(
              [
                ['active_canon', 'Active Canon', 'bg-[var(--status-green)]'],
                ['synthesize', 'Synthesize N → 1', 'bg-[var(--accent)]'],
                ['archive', 'Archive', 'bg-[var(--ink-faint)]'],
                ['skip', 'Skip Zombies', 'bg-[var(--status-amber)]'],
              ] as const
            ).map(([key, label, dot]) => (
              <div key={key} className="px-4 py-3.5 bg-[var(--bg-card)]">
                <dt className="flex items-center gap-2 font-medium text-[var(--ink-secondary)]">
                  <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${dot}`} />
                  {label}
                </dt>
                <dd className="mt-1 text-xl font-semibold tabular text-[var(--ink-primary)]">{countAction(key)}</dd>
              </div>
            ))}
          </dl>

          {/* Per-Document Decision Cards */}
          <div className="space-y-4">
            {analyzed.map((item) => {
              const currentAction = actions[item.id] ?? 'skip';
              return (
                <article
                  key={item.id}
                  className="p-5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-xs)] space-y-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                          {item.title}
                        </h3>
                        <span className="text-2xs px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] font-medium">
                          {item.recommended_page_type}
                        </span>
                        <span className="text-2xs text-[var(--ink-muted)] tabular">
                          {item.word_count} words
                        </span>
                      </div>
                      <div className="text-xs text-[var(--ink-muted)]">
                        Source: <span className="font-mono">{item.filename}</span> · {item.reason}
                      </div>
                    </div>

                    {/* Segmented Action Picker */}
                    <div className="inline-flex rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 text-2xs">
                      {(
                        [
                          ['active_canon', 'Active Canon'],
                          ['synthesize', 'Synthesize'],
                          ['archive', 'Archive'],
                          ['skip', 'Skip'],
                        ] as const
                      ).map(([actKey, label]) => (
                        <button
                          key={actKey}
                          type="button"
                          onClick={() => setActions((prev) => ({ ...prev, [item.id]: actKey }))}
                          className={`px-2.5 py-1 rounded-sm font-medium transition cursor-pointer ${
                            currentAction === actKey
                              ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                              : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {currentAction !== 'skip' && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-[var(--ink-muted)] font-medium">Target path:</span>
                      <input
                        type="text"
                        value={targets[item.id] ?? item.suggested_path}
                        onChange={(e) =>
                          setTargets((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        className="flex-1 min-w-[220px] px-2.5 py-1 rounded-sm font-mono text-2xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  )}

                  {item.warnings.map((warning) => (
                    <p key={warning} className="flex items-start gap-1.5 text-xs text-[var(--status-amber)]">
                      <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
                      <span>{warning}</span>
                    </p>
                  ))}

                  <details className="group pt-1">
                    <summary className="list-none inline-flex items-center gap-1 text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer">
                      <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
                      <span>Preview converted Markdown</span>
                    </summary>
                    <div className="mt-3 p-4 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] max-h-72 overflow-y-auto app-scroll">
                      <MarkdownRenderer markdown={item.markdown} theme={theme} />
                    </div>
                  </details>
                </article>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="button"
              onClick={() => setStage('intake')}
              className="px-3.5 py-2 rounded-sm text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] bg-[var(--bg-subtle)] cursor-pointer"
            >
              ← Back to Intake
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={runExecute}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-sm text-xs font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 shadow-[var(--shadow-xs)] cursor-pointer transition"
            >
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              <span>{busy ? 'Executing…' : 'Execute Triage Plan'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Stage 3: Summary */}
      {stage === 'done' && result && (
        <div className="p-6 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-xs)] space-y-5">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-[var(--status-green)]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">
              Import triage complete
            </h2>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-sm bg-[var(--status-green-bg)] text-[var(--status-green)]">
              <div className="font-medium">Active Canon</div>
              <div className="text-lg font-semibold tabular mt-0.5">{result.created.length}</div>
            </div>
            <div className="p-3 rounded-sm bg-[var(--accent-soft)] text-[var(--accent)]">
              <div className="font-medium">Synthesis Queued</div>
              <div className="text-lg font-semibold tabular mt-0.5">
                {result.proposals_created.length}
              </div>
            </div>
            <div className="p-3 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
              <div className="font-medium">Archived</div>
              <div className="text-lg font-semibold tabular mt-0.5">{result.archived.length}</div>
            </div>
            <div className="p-3 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
              <div className="font-medium">Skipped</div>
              <div className="text-lg font-semibold tabular mt-0.5">{result.skipped}</div>
            </div>
          </div>

          {result.created.length > 0 && (
            <div className="space-y-1.5 text-xs">
              <div className="font-semibold text-[var(--ink-secondary)]">Created pages:</div>
              <div className="flex flex-wrap gap-2">
                {result.created.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => onOpenPage(p)}
                    className="px-2.5 py-1 rounded-sm font-mono bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] text-[var(--accent)] cursor-pointer"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-2">
            {result.proposals_created.length > 0 && (
              <button
                type="button"
                onClick={onOpenActivity}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm text-xs font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Review Synthesized Proposals</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setStage('intake');
                setStaged([]);
                setAnalyzed([]);
                setResult(null);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] text-[var(--ink-primary)] cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Start another import</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
