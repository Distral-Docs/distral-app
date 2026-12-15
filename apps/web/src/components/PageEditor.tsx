import { useState, type FormEvent } from 'react';
import { AlertTriangle, Eye, Save, X } from 'lucide-react';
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
  const [content, setContent] = useState(initialPage?.content_markdown ?? '# Overview\n\n');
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
          `Revision conflict: this page was updated to ${String(
            err.details?.current_revision ?? 'a newer commit',
          ).slice(0, 7)} while you were editing. Cancel or copy your edits, reload the page, and retry.`,
        );
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save page');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-4xl mx-auto px-6 py-8 space-y-5">
      <div className="flex items-center justify-between border-b border-[#E2E4E9] pb-4">
        <div>
          <h2 className="text-lg font-semibold text-[#141517]">
            {mode === 'create' ? 'Create Canonical Page' : `Editing ${initialPage?.page_path}`}
          </h2>
          <p className="text-xs text-[#6B7280]">
            Commits atomically to Git with your human identity.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPreview((p) => !p)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#F4F5F7] border border-[#E2E4E9] rounded hover:bg-[#EAECEF] cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            {preview ? 'Edit' : 'Preview'}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#4B5563] hover:text-[#141517] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" /> Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-[#141517] hover:bg-[#272A2E] disabled:opacity-50 rounded cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Committing...' : 'Commit Change'}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-3 text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {mode === 'create' && (
          <div>
            <label className="block text-xs font-medium text-[#374151] mb-1">
              Canonical Path
            </label>
            <input
              type="text"
              value={pagePath}
              onChange={(e) => setPagePath(e.target.value)}
              placeholder="wiki/default/topic.md"
              required
              className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
        )}
        <div className={mode === 'edit' ? 'md:col-span-2' : ''}>
          <label className="block text-xs font-medium text-[#374151] mb-1">Title</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            className="w-full px-3 py-1.5 text-sm bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#374151] mb-1">Page Type</label>
          <select
            value={pageType}
            onChange={(e) => setPageType(e.target.value)}
            className="w-full px-3 py-1.5 text-sm bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
          >
            {PAGE_TYPES.map((pt) => (
              <option key={pt} value={pt}>
                {pt}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-[#374151] mb-1">Status</label>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-full px-3 py-1.5 text-sm bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
          >
            {['active', 'draft', 'superseded', 'archived'].map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-[#374151] mb-1">
            Tags (comma-separated)
          </label>
          <input
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="architecture, oauth"
            className="w-full px-3 py-1.5 text-sm bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#374151] mb-1">
            Commit Summary
          </label>
          <input
            type="text"
            value={changeSummary}
            onChange={(e) => setChangeSummary(e.target.value)}
            placeholder="Describe what changed and why"
            className="w-full px-3 py-1.5 text-sm bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
      </div>

      {preview ? (
        <div className="p-6 bg-white border border-[#E2E4E9] rounded-md min-h-[420px]">
          <MarkdownRenderer markdown={content} />
        </div>
      ) : (
        <div>
          <label className="block text-xs font-medium text-[#374151] mb-1">
            Markdown Body (supports GFM tables, Mermaid diagrams, and &lt;!-- human:lock --&gt;)
          </label>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={20}
            required
            className="w-full p-4 text-sm font-mono bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8] leading-relaxed"
          />
        </div>
      )}
    </form>
  );
}
