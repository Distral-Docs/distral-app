import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bold,
  Code,
  Columns2,
  GitBranch,
  Heading2,
  Italic,
  LayoutList,
  Link2,
  Lock,
  PencilLine,
  Save,
  Table2,
  X,
} from 'lucide-react';
import { api, ApiError, type PageReadResponse } from '../api';
import type { ThemeMode } from '../ui/platform';
import { LivingCanvas } from './LivingCanvas';
import { MarkdownRenderer } from './MarkdownRenderer';

const PAGE_TYPES = [
  'architecture',
  'decision',
  'spec',
  'guide',
  'runbook',
  'note',
  'reference',
  'index',
];

type EditorView = 'canvas' | 'markdown' | 'split';

export function PageEditor({
  mode,
  theme = 'light',
  initialPathPrefix,
  initialPage,
  onSaved,
  onCancel,
  onDirtyChange,
}: {
  mode: 'create' | 'edit';
  theme?: ThemeMode;
  initialPathPrefix?: string;
  initialPage?: PageReadResponse;
  onSaved: (pagePath: string) => void;
  onCancel: () => void;
  /** Reports whether the form differs from what was loaded, so leaving can warn first. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [pagePath, setPagePath] = useState(
    initialPage?.page_path ?? initialPathPrefix ?? 'wiki/default/',
  );
  const [title, setTitle] = useState(initialPage?.frontmatter.title ?? '');
  const [pageType, setPageType] = useState(initialPage?.frontmatter.page_type ?? 'note');
  const [status, setStatus] = useState(initialPage?.frontmatter.status ?? 'active');
  const [tagsText, setTagsText] = useState((initialPage?.frontmatter.tags ?? []).join(', '));
  const [content, setContent] = useState(initialPage?.content_markdown ?? '## Overview\n\n');
  const [changeSummary, setChangeSummary] = useState('');
  const [editorView, setEditorView] = useState<EditorView>('canvas');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialSnapshot = useRef(
    JSON.stringify([pagePath, title, pageType, status, tagsText, content, changeSummary]),
  );
  const dirty =
    JSON.stringify([pagePath, title, pageType, status, tagsText, content, changeSummary]) !==
    initialSnapshot.current;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const saveDocument = useCallback(async () => {
    setError(null);
    setSaving(true);
    const tags = tagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      if (mode === 'create') {
        const res = await api.createPage({
          page_path: pagePath.trim(),
          title: title.trim(),
          page_type: pageType,
          status,
          tags,
          content_markdown: content,
          change_summary: changeSummary.trim() || undefined,
        });
        onSaved(res.page_path);
      } else {
        const res = await api.updatePage({
          page_path: initialPage!.page_path,
          expected_revision: initialPage!.revision,
          title: title.trim(),
          page_type: pageType,
          status,
          tags,
          content_markdown: content,
          change_summary: changeSummary.trim() || undefined,
        });
        onSaved(res.page_path);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REVISION_CONFLICT') {
        setError(
          `Revision conflict: this page advanced to ${String(
            err.details?.current_revision ?? 'a newer commit',
          ).slice(0, 7)} while you were editing. Copy your edits, reload the page, and retry.`,
        );
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save page');
      }
    } finally {
      setSaving(false);
    }
  }, [changeSummary, content, initialPage, mode, onSaved, pagePath, pageType, status, tagsText, title]);

  function submit(e: FormEvent) {
    e.preventDefault();
    void saveDocument();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving && title.trim()) {
          void saveDocument();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveDocument, saving, title]);

  function insertSnippet(before: string, after = '', placeholder = '') {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const selected = content.slice(start, end) || placeholder;
    const next = content.slice(0, start) + before + selected + after + content.slice(end);
    setContent(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      const cursorEnd = cursorStart + selected.length;
      el.setSelectionRange(cursorStart, cursorEnd);
    });
  }

  return (
    <form
      onSubmit={submit}
      className={`${
        editorView === 'split' ? 'max-w-[1180px]' : 'max-w-[780px]'
      } mx-auto px-6 sm:px-10 py-8 space-y-6 transition-all`}
    >
      {/* Editor Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-subtle)]">
        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5">
          <button
            type="button"
            onClick={() => setEditorView('canvas')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
              editorView === 'canvas'
                ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <LayoutList className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Canvas</span>
          </button>
          <button
            type="button"
            onClick={() => setEditorView('markdown')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
              editorView === 'markdown'
                ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <PencilLine className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Markdown</span>
          </button>
          <button
            type="button"
            onClick={() => setEditorView('split')}
            className={`hidden lg:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
              editorView === 'split'
                ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Split</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-[7px] transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Cancel</span>
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-[7px] shadow-[var(--shadow-xs)] transition cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{saving ? 'Saving…' : 'Save changes'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3.5 rounded-xl text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Title & Inline Property Pills */}
      <div className="space-y-4">
        <div>
          <label htmlFor="editor-title" className="sr-only">
            Page Title
          </label>
          <input
            id="editor-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Untitled document"
            required
            className="w-full text-[30px] sm:text-[34px] font-semibold tracking-[-0.03em] bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {mode === 'create' && (
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
              <span className="font-medium">Path</span>
              <input
                type="text"
                value={pagePath}
                onChange={(e) => setPagePath(e.target.value)}
                placeholder="wiki/default/topic.md"
                required
                className="bg-transparent font-mono text-[11.5px] text-[var(--ink-primary)] focus:outline-none w-48 sm:w-56"
              />
            </label>
          )}

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
            <span className="font-medium">Type</span>
            <select
              value={pageType}
              onChange={(e) => setPageType(e.target.value)}
              className="bg-transparent font-medium text-[var(--ink-primary)] focus:outline-none cursor-pointer"
            >
              {PAGE_TYPES.map((pt) => (
                <option key={pt} value={pt}>
                  {pt}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
            <span className="font-medium">Status</span>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="bg-transparent font-medium text-[var(--ink-primary)] focus:outline-none cursor-pointer"
            >
              {['active', 'draft', 'superseded', 'archived'].map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-muted)]">
            <span className="font-medium">Tags</span>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="architecture, oauth"
              className="bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none w-36"
            />
          </label>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-muted)] flex-1 min-w-[200px]">
            <span className="font-medium shrink-0">Note</span>
            <input
              type="text"
              value={changeSummary}
              onChange={(e) => setChangeSummary(e.target.value)}
              placeholder="Describe what changed…"
              className="bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none w-full"
            />
          </label>
        </div>
      </div>

      {/* Click-to-Edit Living Canvas vs Markdown / Split */}
      {editorView === 'canvas' ? (
        <div className="pt-2">
          <LivingCanvas markdown={content} theme={theme} onChange={setContent} />
        </div>
      ) : (
        <div
          className={
            editorView === 'split'
              ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 items-start'
              : 'space-y-4'
          }
        >
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-xs)] overflow-hidden">
            <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => insertSnippet('## ', '', 'Section heading')}
                title="Heading 2"
                className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Heading2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('**', '**', 'bold text')}
                title="Bold"
                className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Bold className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('*', '*', 'italic text')}
                title="Italic"
                className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Italic className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('`', '`', 'code')}
                title="Inline code"
                className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Code className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('[[', ']]', 'wiki/default/index.md')}
                title="Insert internal link"
                className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  insertSnippet(
                    '\n| Column A | Column B |\n| --- | --- |\n| Value 1 | Value 2 |\n',
                  )
                }
                title="Insert table"
                className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Table2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  insertSnippet('\n```mermaid\nflowchart LR\n  A[Client] --> B[Service]\n```\n')
                }
                title="Insert Mermaid diagram"
                className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  insertSnippet(
                    '\n<!-- human:lock -->\n',
                    '\n<!-- /human:lock -->\n',
                    'Protected policy statement.',
                  )
                }
                title="Insert Human Lock section"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[var(--status-amber)] hover:bg-[var(--status-amber-bg)] cursor-pointer"
              >
                <Lock className="w-3 h-3" aria-hidden="true" />
                <span>Lock</span>
              </button>
            </div>

            <label htmlFor="editor-body" className="sr-only">
              Markdown Content
            </label>
            <textarea
              ref={textareaRef}
              id="editor-body"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              required
              placeholder="Write canonical Markdown…"
              className="field-grow app-scroll p-4 text-[13.5px] font-mono bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none leading-relaxed resize-none"
            />
          </div>

          {editorView === 'split' && (
            <div className="p-6 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl shadow-[var(--shadow-xs)] min-h-[24rem]">
              <MarkdownRenderer markdown={content} pageTitle={title} theme={theme} />
            </div>
          )}
        </div>
      )}
    </form>
  );
}
