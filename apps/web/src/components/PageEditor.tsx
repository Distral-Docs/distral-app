import { useState, type FormEvent } from 'react';
import { AlertTriangle, ChevronRight, Eye, PencilLine, Save, X } from 'lucide-react';
import { api, ApiError, type PageReadResponse } from '../api';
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

export function PageEditor({
  mode,
  initialPage,
  onSaved,
  onCancel,
}: {
  mode: 'create' | 'edit';
  initialPage?: PageReadResponse;
  onSaved: (pagePath: string) => void;
  onCancel: () => void;
}) {
  const [pagePath, setPagePath] = useState(initialPage?.page_path ?? 'wiki/default/');
  const [title, setTitle] = useState(initialPage?.frontmatter.title ?? '');
  const [pageType, setPageType] = useState(initialPage?.frontmatter.page_type ?? 'note');
  const [status, setStatus] = useState(initialPage?.frontmatter.status ?? 'active');
  const [tagsText, setTagsText] = useState((initialPage?.frontmatter.tags ?? []).join(', '));
  const [content, setContent] = useState(initialPage?.content_markdown ?? '## Overview\n\n');
  const [changeSummary, setChangeSummary] = useState('');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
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
  }

  return (
    <form onSubmit={submit} className="max-w-3xl mx-auto px-6 sm:px-10 py-9 space-y-6">
      {/* Editor Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule-hairline)] pb-4">
        <div className="inline-flex rounded-sm border border-[var(--rule-hairline)] bg-[var(--surface-mist)] p-0.5">
          <button
            type="button"
            onClick={() => setPreview(false)}
            className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-xs transition cursor-pointer ${
              !preview
                ? 'bg-[var(--surface-sheet)] text-[var(--ink-primary)] shadow-2xs'
                : 'text-[var(--ink-secondary)]'
            }`}
          >
            <PencilLine className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Write</span>
          </button>
          <button
            type="button"
            onClick={() => setPreview(true)}
            className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-xs transition cursor-pointer ${
              preview
                ? 'bg-[var(--surface-sheet)] text-[var(--ink-primary)] shadow-2xs'
                : 'text-[var(--ink-secondary)]'
            }`}
          >
            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Preview</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Cancel</span>
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-[var(--ink-primary)] hover:bg-[#262930] disabled:opacity-50 rounded-sm cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{saving ? 'Committing…' : 'Commit Change'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 p-3.5 text-xs text-[#991B1B] bg-[#FEF2F2] border-l-2 border-[var(--signal-red)]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Title Input */}
      <div>
        <label htmlFor="editor-title" className="sr-only">
          Page Title
        </label>
        <input
          id="editor-title"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Document title…"
          required
          className="w-full text-2xl sm:text-3xl font-bold tracking-tight bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] border-b border-transparent focus:border-[var(--rule-medium)] pb-2 focus:outline-none"
        />
      </div>

      {/* Collapsible Metadata Tray */}
      <details open={mode === 'create'} className="group border border-[var(--rule-hairline)] bg-[var(--surface-margin)] px-4 py-3 rounded-sm">
        <summary className="list-none flex items-center justify-between cursor-pointer text-[11px] font-mono uppercase tracking-[0.08em] text-[var(--ink-secondary)]">
          <span>Metadata &amp; Commit Note</span>
          <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
        </summary>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
          {mode === 'create' && (
            <div className="sm:col-span-2">
              <label className="block font-medium text-[var(--ink-secondary)] mb-1">
                Canonical Path
              </label>
              <input
                type="text"
                value={pagePath}
                onChange={(e) => setPagePath(e.target.value)}
                placeholder="wiki/default/topic.md"
                required
                className="w-full px-3 py-1.5 font-mono bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="block font-medium text-[var(--ink-secondary)] mb-1">Page Type</label>
            <select
              value={pageType}
              onChange={(e) => setPageType(e.target.value)}
              className="w-full px-3 py-1.5 bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
            >
              {PAGE_TYPES.map((pt) => (
                <option key={pt} value={pt}>
                  {pt}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block font-medium text-[var(--ink-secondary)] mb-1">Status</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full px-3 py-1.5 bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
            >
              {['active', 'draft', 'superseded', 'archived'].map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block font-medium text-[var(--ink-secondary)] mb-1">
              Tags (comma-separated)
            </label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="architecture, oauth"
              className="w-full px-3 py-1.5 bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-medium text-[var(--ink-secondary)] mb-1">
              Commit Summary
            </label>
            <input
              type="text"
              value={changeSummary}
              onChange={(e) => setChangeSummary(e.target.value)}
              placeholder="What changed and why"
              className="w-full px-3 py-1.5 bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
            />
          </div>
        </div>
      </details>

      {/* Canvas */}
      {preview ? (
        <div className="p-6 bg-[var(--surface-sheet)] border border-[var(--rule-hairline)] rounded-sm min-h-[24rem]">
          <MarkdownRenderer markdown={content} pageTitle={title} />
        </div>
      ) : (
        <div>
          <label htmlFor="editor-body" className="block text-[11px] font-mono uppercase tracking-[0.08em] text-[var(--ink-muted)] mb-2">
            Markdown Content (GFM tables, Mermaid, &lt;!-- human:lock --&gt;)
          </label>
          <textarea
            id="editor-body"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            required
            className="field-grow swiss-scroll p-4 text-[13.5px] font-mono bg-[var(--surface-sheet)] border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none leading-relaxed"
          />
        </div>
      )}
    </form>
  );
}
