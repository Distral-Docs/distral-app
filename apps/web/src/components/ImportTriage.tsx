import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ChevronRight,
  FileText,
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
import { ViewHeader } from './ViewChrome';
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
    <div className="max-w-[52rem] mx-auto px-6 sm:px-10 pt-10 pb-20 space-y-10">
      <ViewHeader
        id="import-heading"
        title="Import"
        subtitle="Bring over a whole wiki from another tool, or add a few documents. You see every change before it is made."
        actions={
        <div className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-sm border border-[var(--border-default)] text-sm">
          <span className="text-[var(--ink-muted)]">Import into</span>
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
              className="w-28 bg-transparent text-[var(--ink-primary)] focus:outline-none"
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
        }
      />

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
          <div>
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">Sort a few documents</h2>
            <p className="mt-1 text-sm text-[var(--ink-muted)]">
              Single Markdown or HTML files are checked against your existing pages before anything is created.
            </p>
          </div>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void handleFilesSelected(e.dataTransfer.files);
            }}
            className="px-6 py-9 rounded-lg bg-[var(--bg-subtle)] text-center space-y-4"
          >
            <div>
              <div className="text-sm font-semibold text-[var(--ink-primary)]">
                Drop Markdown or HTML files here
              </div>
              <p className="mt-1 text-xs text-[var(--ink-muted)]">
                Markdown, HTML or plain text, up to 50 at a time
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
                className="px-3.5 py-1.5 rounded-sm text-xs font-medium bg-[var(--action)] hover:bg-[var(--action-hover)] text-[var(--action-ink)] cursor-pointer transition"
              >
                Choose files
              </button>
              <button
                type="button"
                onClick={() => setStaged(SAMPLE_CONFLUENCE_EXPORT)}
                className="px-3.5 py-1.5 rounded-sm text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-active)] cursor-pointer transition-colors"
              >
                Try it with sample files
              </button>
            </div>
          </div>

          {/* Quick Paste Snippet */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ink-primary)]">
                Or paste a document
              </span>
              <input
                type="text"
                value={pasteName}
                onChange={(e) => setPasteName(e.target.value)}
                placeholder="filename.md or export.html"
                className="px-2.5 py-1 text-xs rounded-sm border border-[var(--border-default)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)] w-52"
              />
            </div>
            <textarea
              value={pasteBody}
              onChange={(e) => setPasteBody(e.target.value)}
              rows={4}
              placeholder="Paste Confluence HTML or Markdown text here…"
              className="w-full p-3 text-sm rounded-sm bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none"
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
                className="px-3.5 py-1.5 rounded-sm text-xs font-medium bg-[var(--action)] hover:bg-[var(--action-hover)] text-[var(--action-ink)] disabled:opacity-45 cursor-pointer"
              >
                {busy ? 'Checking…' : 'Check pasted text'}
              </button>
            </div>
          </div>

          {/* Staged Queue */}
          {staged.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--ink-secondary)]">
                  Ready to check ({staged.length} {staged.length === 1 ? 'file' : 'files'})
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAnalyze()}
                  className="px-4 py-2 rounded-sm text-xs font-medium text-[var(--action-ink)] bg-[var(--action)] hover:bg-[var(--action-hover)] disabled:opacity-50 cursor-pointer transition"
                >
                  {busy ? 'Checking…' : 'Check against your pages'}
                </button>
              </div>
              <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                {staged.map((doc, i) => (
                  <div key={`${doc.filename}-${i}`} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                      <span className="font-medium text-[var(--ink-primary)] truncate">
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

      {/* Stage 2: decide what happens to each document */}
      {stage === 'triage' && (
        <div className="space-y-8">
          {/* How many documents land in each bucket */}
          <dl className="flex flex-wrap gap-x-10 gap-y-4 text-sm">
            {(
              [
                ['active_canon', 'New pages'],
                ['synthesize', 'Merges to review'],
                ['archive', 'Archived'],
                ['skip', 'Skipped'],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="flex items-baseline gap-2">
                <dd className="order-first font-semibold tabular text-[var(--ink-primary)]">{countAction(key)}</dd>
                <dt className="text-[var(--ink-muted)]">{label}</dt>
              </div>
            ))}
          </dl>

          {/* Per-Document Decision Cards */}
          <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
            {analyzed.map((item) => {
              const currentAction = actions[item.id] ?? 'skip';
              return (
                <article
                  key={item.id}
                  className="py-5 space-y-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                          {item.title}
                        </h3>
                        <span className="text-xs text-[var(--ink-muted)] tabular">
                          {formatSpaceName(item.recommended_page_type)}, {item.word_count} words
                        </span>
                      </div>
                      <div className="text-xs text-[var(--ink-muted)]">
                        From {item.filename}. {item.reason}
                      </div>
                    </div>

                    {/* Segmented Action Picker */}
                    <div className="inline-flex rounded-sm bg-[var(--bg-subtle)] p-0.5 text-xs">
                      {(
                        [
                          ['active_canon', 'Add as page'],
                          ['synthesize', 'Suggest a merge'],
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
                      <span className="text-[var(--ink-muted)] font-medium">Save at</span>
                      <input
                        type="text"
                        value={targets[item.id] ?? item.suggested_path}
                        onChange={(e) =>
                          setTargets((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        className="flex-1 min-w-[220px] px-2.5 py-1 rounded-sm font-mono text-2xs bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none"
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
                      <span>Preview</span>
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
              className="px-3.5 py-2 rounded-sm text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Back
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={runExecute}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-sm text-xs font-medium text-[var(--action-ink)] bg-[var(--action)] hover:bg-[var(--action-hover)] disabled:opacity-50 cursor-pointer transition"
            >
              <span>{busy ? 'Importing…' : 'Import documents'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Stage 3: Summary */}
      {stage === 'done' && result && (
        <div className="space-y-6">
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">Import finished</h2>
            <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-4 text-sm">
              {(
                [
                  ['New pages', result.created.length],
                  ['Merges to review', result.proposals_created.length],
                  ['Archived', result.archived.length],
                  ['Skipped', result.skipped],
                ] as const
              ).map(([label, count]) => (
                <div key={label} className="flex items-baseline gap-2">
                  <dd className="order-first font-semibold tabular text-[var(--ink-primary)]">{count}</dd>
                  <dt className="text-[var(--ink-muted)]">{label}</dt>
                </div>
              ))}
            </dl>
          </div>

          {result.created.length > 0 && (
            <div className="space-y-1.5 text-xs">
              <div className="font-medium text-[var(--ink-secondary)]">New pages</div>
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
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm text-xs font-medium text-[var(--action-ink)] bg-[var(--action)] hover:bg-[var(--action-hover)] cursor-pointer"
              >
                Review suggested merges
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
