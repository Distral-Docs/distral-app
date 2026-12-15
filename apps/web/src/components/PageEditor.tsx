import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type React from 'react';
import {
  AlertTriangle,
  History,
  Bold,
  Code,
  Columns2,
  GitBranch,
  Heading2,
  ImagePlus,
  Italic,
  LayoutList,
  Link2,
  Lock,
  PencilLine,
  Save,
  SlidersHorizontal,
  Table2,
  X,
} from 'lucide-react';
import { api, ApiError, type OntologyIssue, type PageReadResponse, type SchemaResponse } from '../api';
import { addMissingSections, cleanRelations } from '../ui/ontology-logic';
import { TypedFields } from './TypedFields';
import type { ThemeMode } from '../ui/platform';
import { LivingCanvas } from './LivingCanvas';
import { MarkdownRenderer } from './MarkdownRenderer';
import { useWikilinkMenu } from './WikilinkMenu';
import {
  checkPagePath,
  clearDraft,
  draftKey,
  loadDraft,
  parseTags,
  sameFields,
  saveDraft,
  suggestPathFromTitle,
  toggleWrap,
  wordStats,
  type DraftFields,
  type LinkablePage,
  type StoredDraft,
} from '../ui/editor-logic';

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

const STATUSES = ['active', 'draft', 'superseded', 'archived'];

const IS_APPLE =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
const MOD = IS_APPLE ? '⌘' : 'Ctrl+';

function formatDraftTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'earlier';
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function PageEditor({
  mode,
  theme = 'light',
  initialPathPrefix,
  initialPage,
  pages = [],
  onSaved,
  onCancel,
  onDirtyChange,
}: {
  mode: 'create' | 'edit';
  theme?: ThemeMode;
  initialPathPrefix?: string;
  initialPage?: PageReadResponse;
  /** Pages offered when typing `[[` to link. */
  pages?: LinkablePage[];
  onSaved: (pagePath: string) => void;
  onCancel: () => void;
  /** Reports whether the form differs from what was loaded, so leaving can warn first. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const initialFields = useRef<DraftFields>({
    pagePath: initialPage?.page_path ?? initialPathPrefix ?? 'wiki/default/',
    title: initialPage?.frontmatter.title ?? '',
    pageType: initialPage?.frontmatter.page_type ?? 'note',
    status: initialPage?.frontmatter.status ?? 'active',
    tagsText: (initialPage?.frontmatter.tags ?? []).join(', '),
    content: initialPage?.content_markdown ?? '## Overview\n\n',
    changeSummary: '',
    properties: { ...(initialPage?.frontmatter.properties ?? {}) },
    relations: (initialPage?.frontmatter.relations ?? []).map((r) => ({ rel: r.rel, to: r.to })),
    reviewIntervalDays:
      initialPage?.frontmatter.review_interval_days !== undefined
        ? String(initialPage.frontmatter.review_interval_days)
        : '',
  }).current;
  const [pagePath, setPagePath] = useState(initialFields.pagePath);
  const [pathTouched, setPathTouched] = useState(mode === 'edit');
  const [title, setTitle] = useState(initialFields.title);
  const [pageType, setPageType] = useState(initialFields.pageType);
  const [status, setStatus] = useState(initialFields.status);
  const [tagsText, setTagsText] = useState(initialFields.tagsText);
  const [content, setContent] = useState(initialFields.content);
  const [changeSummary, setChangeSummary] = useState(initialFields.changeSummary);
  const [properties, setProperties] = useState(initialFields.properties);
  const [relations, setRelations] = useState(initialFields.relations);
  const [reviewIntervalDays, setReviewIntervalDays] = useState(initialFields.reviewIntervalDays ?? '');
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const markdownFileInputRef = useRef<HTMLInputElement>(null);
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [issues, setIssues] = useState<OntologyIssue[]>([]);
  const [checking, setChecking] = useState(false);
  const [baseRevision, setBaseRevision] = useState<string | null>(initialPage?.revision ?? null);
  const [editorView, setEditorView] = useState<EditorView>('canvas');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [triedSave, setTriedSave] = useState(false);
  const [conflict, setConflict] = useState<PageReadResponse | null>(null);
  const [showTheirs, setShowTheirs] = useState(false);

  const fields: DraftFields = {
    pagePath,
    title,
    pageType,
    status,
    tagsText,
    content,
    changeSummary,
    properties,
    relations,
    reviewIntervalDays,
  };
  const ontology = schema?.ontology ?? null;

  // The wiki's page types and ontology decide which fields the editor shows.
  useEffect(() => {
    let alive = true;
    api
      .schema()
      .then((res) => alive && setSchema(res))
      .catch(() => {
        // Without the schema the editor still works with the built-in page types.
      });
    return () => {
      alive = false;
    };
  }, []);

  // Live ontology check: the server's own rules, shortly after typing stops.
  const relationsJson = JSON.stringify(relations);
  const propertiesJson = JSON.stringify(properties);
  useEffect(() => {
    if (!ontology) {
      setIssues([]);
      return;
    }
    const controller = new AbortController();
    setChecking(true);
    const timer = window.setTimeout(() => {
      api
        .validatePage(
          {
            page_path: mode === 'edit' ? initialPage?.page_path : pagePath,
            page_type: pageType,
            properties,
            relations: cleanRelations(relations),
            content_markdown: content,
          },
          controller.signal,
        )
        .then((res) => setIssues(res.issues))
        .catch(() => {
          // Offline or aborted: keep the last result; saving will check again.
        })
        .finally(() => {
          if (!controller.signal.aborted) setChecking(false);
        });
    }, 450);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ontology, pageType, propertiesJson, relationsJson, content, pagePath, mode]);
  const dirty = !sameFields(fields, initialFields);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // ---- On-device draft: survives a closed tab, a crash or a lost connection ----
  const key = draftKey(mode, initialPage?.page_path ?? '');
  const [pendingDraft, setPendingDraft] = useState<StoredDraft | null>(() => {
    const found = loadDraft(key);
    return found && !sameFields(found.fields, initialFields) ? found : null;
  });
  const pendingDraftRef = useRef(pendingDraft);
  pendingDraftRef.current = pendingDraft;
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);

  useEffect(() => {
    if (pendingDraft) return; // don't overwrite a draft they haven't decided about
    if (!dirty) {
      clearDraft(key);
      setDraftSavedAt(null);
      return;
    }
    const timer = window.setTimeout(() => {
      const savedAt = new Date().toISOString();
      if (saveDraft(key, { savedAt, baseRevision, fields })) setDraftSavedAt(savedAt);
    }, 600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dirty, pendingDraft, baseRevision, pagePath, title, pageType, status, tagsText, content, changeSummary, propertiesJson, relationsJson, reviewIntervalDays]);

  // Leaving inside the app means they chose to discard (the app asks first); closing the tab keeps it.
  useEffect(
    () => () => {
      if (!pendingDraftRef.current) clearDraft(key);
    },
    [key],
  );

  function applyFields(f: DraftFields) {
    setPagePath(f.pagePath);
    setTitle(f.title);
    setPageType(f.pageType);
    setStatus(f.status);
    setTagsText(f.tagsText);
    setContent(f.content);
    setChangeSummary(f.changeSummary);
    setProperties(f.properties);
    setRelations(f.relations);
    setReviewIntervalDays(f.reviewIntervalDays ?? '');
  }

  function restoreDraft() {
    if (!pendingDraft) return;
    applyFields(pendingDraft.fields);
    setPathTouched(true);
    // Keep the revision the draft started from, so a newer save shows up as a conflict, not a silent overwrite.
    if (mode === 'edit' && pendingDraft.baseRevision) setBaseRevision(pendingDraft.baseRevision);
    setPendingDraft(null);
  }

  function discardDraft() {
    clearDraft(key);
    setPendingDraft(null);
  }

  // ---- Validation ----
  const pathCheck = checkPagePath(pagePath);
  const titleMissing = !title.trim();
  const pathProblem = mode === 'create' && !pathCheck.ok ? pathCheck.error : null;
  const canSave = !saving && !titleMissing && !pathProblem;

  const saveDocument = useCallback(
    async (revisionOverride?: string) => {
      setTriedSave(true);
      if (titleMissing || pathProblem) return;
      setError(null);
      setSaving(true);
      const tags = parseTags(tagsText);
      const parsedInterval = reviewIntervalDays ? Number.parseInt(reviewIntervalDays, 10) : undefined;
      try {
        if (mode === 'create') {
          const res = await api.createPage({
            page_path: pathCheck.ok ? pathCheck.path : pagePath.trim(),
            title: title.trim(),
            page_type: pageType,
            status,
            tags,
            content_markdown: content,
            change_summary: changeSummary.trim() || undefined,
            properties,
            relations: cleanRelations(relations),
            ...(parsedInterval ? { review_interval_days: parsedInterval } : {}),
          });
          clearDraft(key);
          onSaved(res.page_path);
        } else {
          const res = await api.updatePage({
            page_path: initialPage!.page_path,
            expected_revision: revisionOverride ?? baseRevision ?? initialPage!.revision,
            title: title.trim(),
            page_type: pageType,
            status,
            tags,
            content_markdown: content,
            change_summary: changeSummary.trim() || undefined,
            properties,
            relations: cleanRelations(relations),
            review_interval_days: parsedInterval ?? null,
          });
          clearDraft(key);
          setConflict(null);
          onSaved(res.page_path);
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === 'REVISION_CONFLICT' && initialPage) {
          try {
            setConflict(await api.readPage(initialPage.page_path));
            setShowTheirs(false);
          } catch {
            setError(
              'Someone saved a newer version while you were editing, and it couldn’t be loaded. Your text is still here; try saving again in a moment.',
            );
          }
        } else if (err instanceof ApiError && err.code === 'ONTOLOGY_VIOLATION') {
          const found = Array.isArray(err.details?.issues) ? (err.details!.issues as OntologyIssue[]) : [];
          setIssues(found);
          setError(
            found.length === 1
              ? "This page doesn't fit the wiki's ontology yet. Fix the field marked below, then save again."
              : "This page doesn't fit the wiki's ontology yet. Fix the fields marked below, then save again.",
          );
        } else if (err instanceof ApiError && err.status === 409 && mode === 'create') {
          setError('A page already exists at this path. Pick another path or open that page to edit it.');
        } else {
          setError(err instanceof Error ? err.message : 'Failed to save page');
        }
      } finally {
        setSaving(false);
      }
    },
    [baseRevision, changeSummary, content, initialPage, key, mode, onSaved, pagePath, pageType, pathCheck, pathProblem, properties, relations, reviewIntervalDays, status, tagsText, title, titleMissing],
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    void saveDocument();
  }

  function saveMineOnTop() {
    if (!conflict) return;
    setBaseRevision(conflict.revision);
    void saveDocument(conflict.revision);
  }

  function takeTheirs() {
    if (!conflict) return;
    const ok = window.confirm('Replace your edits with the newer version? Your changes will be lost.');
    if (!ok) return;
    applyFields({
      pagePath: conflict.page_path,
      title: conflict.frontmatter.title,
      pageType: conflict.frontmatter.page_type,
      status: conflict.frontmatter.status,
      tagsText: conflict.frontmatter.tags.join(', '),
      content: conflict.content_markdown,
      changeSummary: '',
      properties: { ...(conflict.frontmatter.properties ?? {}) },
      relations: (conflict.frontmatter.relations ?? []).map((r) => ({ rel: r.rel, to: r.to })),
      reviewIntervalDays:
        conflict.frontmatter.review_interval_days !== undefined
          ? String(conflict.frontmatter.review_interval_days)
          : '',
    });
    setBaseRevision(conflict.revision);
    setConflict(null);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving) void saveDocument();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveDocument, saving]);

  // ---- Markdown field helpers ----
  const wikilinks = useWikilinkMenu({
    pages,
    textareaRef,
    value: content,
    onValueChange: setContent,
  });

  function setSelection(next: string, selStart: number, selEnd: number) {
    const el = textareaRef.current;
    setContent(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(selStart, selEnd);
      wikilinks.refresh();
    });
  }

  function insertSnippet(before: string, after = '', placeholder = '') {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const selected = content.slice(start, end) || placeholder;
    const next = content.slice(0, start) + before + selected + after + content.slice(end);
    setSelection(next, start + before.length, start + before.length + selected.length);
  }

  function wrap(marker: string, placeholder: string) {
    const el = textareaRef.current;
    if (!el) return;
    const r = toggleWrap(content, el.selectionStart ?? 0, el.selectionEnd ?? 0, marker, placeholder);
    setSelection(r.text, r.selStart, r.selEnd);
  }

  function startLink() {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    if (start !== end) {
      // Selected text becomes the label; the menu opens to pick the page.
      const label = content.slice(start, end);
      const next = `${content.slice(0, start)}[[${label}${content.slice(end)}`;
      setSelection(next, start + 2 + label.length, start + 2 + label.length);
      return;
    }
    setSelection(`${content.slice(0, start)}[[${content.slice(end)}`, start + 2, start + 2);
  }

  function onMarkdownKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (wikilinks.handleKeyDown(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'b') {
      e.preventDefault();
      wrap('**', 'bold text');
    } else if (k === 'i') {
      e.preventDefault();
      wrap('*', 'italic text');
    } else if (k === 'k') {
      e.preventDefault();
      startLink();
    } else if (k === 'e') {
      e.preventDefault();
      wrap('`', 'code');
    }
  }

  const currentWorkspace = (() => {
    if (initialPage?.frontmatter.workspace) return initialPage.frontmatter.workspace;
    const raw = (pathCheck.ok ? pathCheck.path : pagePath).replace(/^\/+/, '');
    const parts = raw.split('/');
    if (parts[0] === 'wiki' && parts.length >= 3 && parts[1]) return parts[1];
    return 'default';
  })();

  const handleUploadImage = useCallback(
    async (file: File): Promise<{ url: string; alt: string } | null> => {
      setError(null);
      setUploadingImage(true);
      try {
        const uploaded = await api.uploadAsset(file, currentWorkspace);
        const cleanAlt =
          file.name
            .replace(/\.[^.]+$/, '')
            .replace(/[-_]+/g, ' ')
            .trim() || 'image';
        return { url: uploaded.url, alt: cleanAlt };
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Image upload failed');
        return null;
      } finally {
        setUploadingImage(false);
      }
    },
    [currentWorkspace],
  );

  const insertUploadedImageIntoMarkdown = useCallback(
    async (file: File) => {
      const res = await handleUploadImage(file);
      if (!res) return;
      const snippet = `\n![${res.alt}](${res.url})\n`;
      const el = textareaRef.current;
      if (!el) {
        setContent((prev) => `${prev.trimEnd()}\n${snippet}`);
        return;
      }
      const start = el.selectionStart ?? content.length;
      const end = el.selectionEnd ?? content.length;
      const next = content.slice(0, start) + snippet + content.slice(end);
      setSelection(next, start + snippet.length, start + snippet.length);
    },
    [handleUploadImage, content],
  );

  const pageTypes = schema?.allowed_page_types?.length ? schema.allowed_page_types : PAGE_TYPES;

  const stats = wordStats(content);
  const saveState = saving
    ? 'Saving…'
    : dirty
      ? draftSavedAt
        ? 'Unsaved · kept on this device'
        : 'Unsaved changes'
      : mode === 'edit'
        ? 'No changes yet'
        : 'New page';

  const viewButton = (view: EditorView, label: string, Icon: typeof LayoutList, extra = '') => (
    <button
      type="button"
      onClick={() => setEditorView(view)}
      aria-pressed={editorView === view}
      className={`${extra || 'inline-flex'} items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
        editorView === view
          ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
          : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
      }`}
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );

  const toolButton = (label: string, shortcut: string | null, onClick: () => void, Icon: typeof Bold) => (
    <button
      type="button"
      onClick={onClick}
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      title={shortcut ? `${label} · ${shortcut}` : label}
      className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );

  const showTitleError = triedSave && titleMissing;
  const activePropsCount =
    Object.keys(properties).length + relations.filter((r) => r.rel && r.to).length;
  const showPropertiesPanel = Boolean(schema && (propertiesOpen || issues.length > 0));

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label={mode === 'create' ? 'New page' : `Editing ${initialFields.title || 'page'}`}
      className={`${
        editorView === 'split' || showTheirs ? 'max-w-[1180px]' : 'max-w-[820px]'
      } mx-auto px-5 sm:px-10 pt-0 pb-12 space-y-6 transition-all`}
    >
      {/* Sticky Frosted Editor Action Bar */}
      <div className="sticky top-0 z-10 -mx-5 sm:-mx-10 px-5 sm:px-10 py-3 bg-[var(--bg-canvas)]/92 backdrop-blur-md border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Editor layout"
          className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5"
        >
          {viewButton('canvas', 'Visual', LayoutList)}
          {viewButton('markdown', 'Markdown', PencilLine)}
          {viewButton('split', 'Split', Columns2, 'hidden lg:inline-flex')}
        </div>

        <div className="flex items-center gap-2">
          <span
            aria-live="polite"
            className={`hidden sm:inline-flex items-center gap-1.5 text-[11.5px] mr-1 ${
              dirty ? 'text-[var(--status-amber)]' : 'text-[var(--ink-muted)]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full ${dirty ? 'bg-[var(--status-amber)]' : 'bg-[var(--ink-faint)]'}`}
            />
            {saveState}
          </span>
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
            aria-disabled={!canSave}
            title={`Save · ${MOD}S`}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 aria-disabled:opacity-60 rounded-[7px] shadow-[var(--shadow-xs)] transition cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{saving ? 'Saving…' : mode === 'create' ? 'Create page' : 'Save changes'}</span>
          </button>
        </div>
      </div>

      {pendingDraft && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 p-3.5 rounded-xl text-xs text-[var(--ink-secondary)] bg-[var(--bg-subtle)] border border-[var(--border-default)]"
        >
          <History className="w-4 h-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="flex-1 min-w-[200px]">
            You have unsaved edits to this {mode === 'create' ? 'new page' : 'page'} from{' '}
            {formatDraftTime(pendingDraft.savedAt)}, kept on this device.
            {mode === 'edit' &&
              pendingDraft.baseRevision &&
              initialPage &&
              pendingDraft.baseRevision !== initialPage.revision &&
              ' The page has been saved by someone since, so saving them will ask how to combine.'}
          </span>
          <button
            type="button"
            onClick={restoreDraft}
            className="px-3 py-1.5 rounded-[7px] font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            Restore edits
          </button>
          <button
            type="button"
            onClick={discardDraft}
            className="px-3 py-1.5 rounded-[7px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            Discard
          </button>
        </div>
      )}

      {conflict && (
        <div
          role="alert"
          className="space-y-3 p-4 rounded-xl text-xs text-[var(--ink-secondary)] bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--status-amber)]" aria-hidden="true" />
            <p>
              <span className="font-semibold text-[var(--ink-primary)]">
                Someone saved a newer version while you were editing.
              </span>{' '}
              Your text is still here. Compare the two, then keep yours on top or switch to theirs.
              {conflict.frontmatter.last_modified_by?.actor &&
                ` Last saved by ${conflict.frontmatter.last_modified_by.actor}.`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 pl-6">
            <button
              type="button"
              onClick={() => setShowTheirs((v) => !v)}
              aria-expanded={showTheirs}
              className="px-3 py-1.5 rounded-[7px] font-medium border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {showTheirs ? 'Hide newer version' : 'Compare with newer version'}
            </button>
            <button
              type="button"
              onClick={saveMineOnTop}
              disabled={saving}
              className="px-3 py-1.5 rounded-[7px] font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
            >
              Save mine on top
            </button>
            <button
              type="button"
              onClick={takeTheirs}
              className="px-3 py-1.5 rounded-[7px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Use their version
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3.5 rounded-xl text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Title & Clean Inline Metadata Strip */}
      <div className="space-y-4 pt-1">
        <div>
          <label htmlFor="editor-title" className="sr-only">
            Page title
          </label>
          <input
            id="editor-title"
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (mode === 'create' && !pathTouched) {
                setPagePath(suggestPathFromTitle(pagePath, e.target.value));
              }
            }}
            placeholder="Untitled document"
            required
            aria-invalid={showTitleError || undefined}
            aria-describedby={showTitleError ? 'editor-title-error' : undefined}
            className="w-full text-[30px] sm:text-[36px] font-semibold tracking-[-0.03em] leading-[1.15] bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none"
          />
          {showTitleError && (
            <p id="editor-title-error" className="mt-1.5 text-xs text-[var(--status-red)]">
              Add a title before saving.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs pb-3 border-b border-[var(--border-subtle)]">
          {mode === 'create' && (
            <div className="flex flex-wrap items-center gap-2 w-full mb-1">
              <label
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-card)] border shadow-[var(--shadow-xs)] text-[var(--ink-muted)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)] ${
                  pathProblem && (pathTouched || triedSave)
                    ? 'border-[var(--status-red-border)]'
                    : 'border-[var(--border-subtle)] focus-within:border-[var(--accent)]'
                }`}
              >
                <span className="font-medium">Path</span>
                <input
                  type="text"
                  value={pagePath}
                  onChange={(e) => {
                    setPagePath(e.target.value);
                    setPathTouched(true);
                  }}
                  placeholder="wiki/default/topic.md"
                  required
                  spellCheck={false}
                  aria-invalid={Boolean(pathProblem && (pathTouched || triedSave)) || undefined}
                  aria-describedby="editor-path-hint"
                  className="bg-transparent font-mono text-[11.5px] text-[var(--ink-primary)] focus:outline-none w-48 sm:w-64"
                />
              </label>
              <span
                id="editor-path-hint"
                className={`text-[11px] ${
                  pathProblem && (pathTouched || triedSave)
                    ? 'text-[var(--status-red)]'
                    : 'text-[var(--ink-muted)]'
                }`}
              >
                {pathProblem
                  ? pathTouched || triedSave
                    ? pathProblem
                    : 'Type a title and the path fills in.'
                  : pathCheck.ok && pathCheck.path !== pagePath.trim()
                    ? `Saves as ${pathCheck.path}`
                    : 'Path looks good.'}
              </span>
            </div>
          )}

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
            <span className="font-medium">Type</span>
            <select
              value={pageType}
              onChange={(e) => setPageType(e.target.value)}
              className="bg-transparent font-medium text-[var(--ink-primary)] focus:outline-none cursor-pointer"
            >
              {(pageTypes.includes(pageType) ? pageTypes : [pageType, ...pageTypes]).map((pt) => (
                <option key={pt} value={pt}>
                  {pt}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
            <span className="font-medium">Status</span>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="bg-transparent font-medium text-[var(--ink-primary)] focus:outline-none cursor-pointer"
            >
              {STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
            <span className="font-medium">SLA</span>
            <select
              aria-label="Freshness review interval"
              value={reviewIntervalDays}
              onChange={(e) => setReviewIntervalDays(e.target.value)}
              className="bg-transparent font-medium text-[var(--ink-primary)] focus:outline-none cursor-pointer"
            >
              <option value="">Default (60d)</option>
              <option value="30">30 days</option>
              <option value="60">60 days</option>
              <option value="90">90 days</option>
              <option value="180">180 days</option>
              <option value="365">365 days</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
            <span className="font-medium">Tags</span>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="architecture, oauth"
              aria-describedby="editor-tags-hint"
              className="bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none w-32 sm:w-40"
            />
            <span id="editor-tags-hint" className="sr-only">
              Separate tags with commas.
            </span>
          </label>

          {schema && (
            <button
              type="button"
              aria-expanded={showPropertiesPanel}
              onClick={() => setPropertiesOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border shadow-[var(--shadow-xs)] font-medium transition cursor-pointer ${
                issues.length > 0
                  ? 'bg-[var(--status-red-bg)] border-[var(--status-red-border)] text-[var(--status-red)]'
                  : showPropertiesPanel
                    ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-default)]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                Properties
                {issues.length > 0
                  ? ` (${issues.length} issue${issues.length === 1 ? '' : 's'})`
                  : activePropsCount > 0
                    ? ` (${activePropsCount})`
                    : ''}
              </span>
            </button>
          )}
        </div>
      </div>

      {showPropertiesPanel && schema && (
        <TypedFields
          ontology={ontology}
          pageType={pageType}
          pagePath={mode === 'edit' ? (initialPage?.page_path ?? pagePath) : pathCheck.ok ? pathCheck.path : pagePath}
          properties={properties}
          onPropertiesChange={setProperties}
          relations={relations}
          onRelationsChange={setRelations}
          pages={pages}
          issues={issues}
          checking={checking}
          content={content}
          onAddSections={(missing) => setContent((c) => addMissingSections(c, missing))}
        />
      )}

      <div className={showTheirs && conflict ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 items-start' : ''}>
        <div className="min-w-0">
          {/* Click-to-Edit Living Canvas vs Markdown / Split */}
          {editorView === 'canvas' ? (
            <div className="pt-2">
              <LivingCanvas
                markdown={content}
                theme={theme}
                onChange={setContent}
                pages={pages}
                onUploadImage={handleUploadImage}
              />
            </div>
          ) : (
            <div
              className={
                editorView === 'split' && !showTheirs
                  ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 items-start'
                  : 'space-y-4'
              }
            >
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-xs)] overflow-hidden">
                <div
                  role="toolbar"
                  aria-label="Formatting"
                  aria-controls="editor-body"
                  className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex flex-wrap items-center gap-1"
                >
                  {toolButton('Heading 2', null, () => insertSnippet('## ', '', 'Section heading'), Heading2)}
                  {toolButton('Bold', `${MOD}B`, () => wrap('**', 'bold text'), Bold)}
                  {toolButton('Italic', `${MOD}I`, () => wrap('*', 'italic text'), Italic)}
                  {toolButton('Inline code', `${MOD}E`, () => wrap('`', 'code'), Code)}
                  {toolButton('Link to a page', `${MOD}K`, startLink, Link2)}
                  {toolButton(
                    'Insert table',
                    null,
                    () => insertSnippet('\n| Column A | Column B |\n| --- | --- |\n| Value 1 | Value 2 |\n'),
                    Table2,
                  )}
                  {toolButton(
                    'Insert Mermaid diagram',
                    null,
                    () => insertSnippet('\n```mermaid\nflowchart LR\n  A[Client] --> B[Service]\n```\n'),
                    GitBranch,
                  )}
                  <input
                    ref={markdownFileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void insertUploadedImageIntoMarkdown(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingImage}
                    onClick={() => markdownFileInputRef.current?.click()}
                    aria-label="Upload image (PNG, JPEG, WebP, GIF)"
                    title="Upload image"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{uploadingImage ? 'Uploading…' : 'Image'}</span>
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
                    aria-label="Insert human lock section, which AI edits can't change"
                    title="Insert human lock section"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[var(--status-amber)] hover:bg-[var(--status-amber-bg)] cursor-pointer"
                  >
                    <Lock className="w-3 h-3" aria-hidden="true" />
                    <span>Lock</span>
                  </button>
                </div>

                <label htmlFor="editor-body" className="sr-only">
                  Markdown content. Type two square brackets to link to a page.
                </label>
                <div className="relative">
                  <textarea
                    ref={textareaRef}
                    id="editor-body"
                    value={content}
                    onChange={(e) => {
                      setContent(e.target.value);
                      wikilinks.refresh();
                    }}
                    onKeyDown={onMarkdownKeyDown}
                    onKeyUp={(e) => {
                      if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') {
                        if (!wikilinks.open) wikilinks.refresh();
                      }
                    }}
                    onClick={() => wikilinks.refresh()}
                    onBlur={() => window.setTimeout(() => wikilinks.refresh(), 0)}
                    onPaste={(e) => {
                      const item = Array.from(e.clipboardData?.items ?? []).find((it) =>
                        it.type.startsWith('image/'),
                      );
                      const file = item?.getAsFile();
                      if (file) {
                        e.preventDefault();
                        void insertUploadedImageIntoMarkdown(file);
                      }
                    }}
                    onDrop={(e) => {
                      const file = Array.from(e.dataTransfer.files).find((f) =>
                        f.type.startsWith('image/'),
                      );
                      if (file) {
                        e.preventDefault();
                        void insertUploadedImageIntoMarkdown(file);
                      }
                    }}
                    {...wikilinks.comboboxProps}
                    placeholder="Write canonical Markdown… Type [[ to link a page."
                    className="field-grow app-scroll p-4 text-[13.5px] font-mono bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none leading-relaxed resize-none w-full"
                  />
                  {wikilinks.menu}
                </div>
              </div>

              {editorView === 'split' && !showTheirs && (
                <div className="p-6 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl shadow-[var(--shadow-xs)] min-h-[24rem]">
                  <MarkdownRenderer markdown={content} pageTitle={title} theme={theme} />
                </div>
              )}
            </div>
          )}
        </div>

        {showTheirs && conflict && (
          <section
            aria-label="Newer version, read only"
            className="rounded-xl border border-[var(--status-amber-border)] bg-[var(--bg-card)] shadow-[var(--shadow-xs)] overflow-hidden"
          >
            <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--status-amber-bg)] text-[11.5px] font-medium text-[var(--ink-secondary)]">
              Newer version · {conflict.frontmatter.title} · read only
            </div>
            <pre className="app-scroll max-h-[70vh] overflow-auto p-4 text-[12.5px] font-mono whitespace-pre-wrap text-[var(--ink-secondary)]">
              {conflict.content_markdown}
            </pre>
          </section>
        )}
      </div>

      {/* Bottom Commit Summary & Document Stats Bar */}
      <div className="pt-4 border-t border-[var(--border-subtle)] space-y-3">
        <label className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] text-xs text-[var(--ink-muted)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]">
          <span className="font-medium text-[var(--ink-secondary)] shrink-0">Commit note</span>
          <input
            type="text"
            value={changeSummary}
            onChange={(e) => setChangeSummary(e.target.value)}
            placeholder="Summarize what changed for the Git history (optional)…"
            className="bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none w-full"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--ink-muted)]">
          <span>
            {stats.words.toLocaleString()} {stats.words === 1 ? 'word' : 'words'}
            {stats.minutes > 0 && ` · ${stats.minutes} min read`}
          </span>
          <span className="hidden sm:inline">
            {MOD}S save · / insert block · [[ link a page
          </span>
        </div>
      </div>
    </form>
  );
}
