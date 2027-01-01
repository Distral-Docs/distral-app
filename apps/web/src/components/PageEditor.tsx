import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type React from 'react';
import {
  AlertTriangle,
  ChevronRight,
  History,
  Bold,
  Code,
  Columns2,
  Folder,
  GitBranch,
  Heading2,
  ImagePlus,
  Italic,
  LayoutList,
  Link2,
  Lock,
  Maximize2,
  Menu,
  Minimize2,
  PanelRight,
  PencilLine,
  Plus,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError, type OntologyIssue, type PageReadResponse, type SchemaResponse } from '../api';
import { addMissingSections, cleanRelations, usesTypedFields } from '../ui/ontology-logic';
import { TypedFields } from './TypedFields';
import type { DocWidthMode, ThemeMode } from '../ui/platform';
import { formatSpaceName, titleFromPath } from '../ui/platform';
import {
  findPageTemplate,
  PAGE_TEMPLATES,
  replaceSpaceInPath,
  slugifySpace,
  spaceOfPath,
} from '../ui/page-templates';
import { ConfirmDialog } from './UiStates';
import { DocumentPanel, useDocumentPanel } from './DocumentPanel';
import { LivingCanvas } from './LivingCanvas';
import { MarkdownRenderer } from './MarkdownRenderer';
import { useWikilinkMenu } from './WikilinkMenu';
import { useDeveloperMode } from './DeveloperMode';
import {
  checkPagePath,
  clearDraft,
  draftKey,
  EARLIER_DRAFT_KEY,
  loadDraft,
  parseCodePaths,
  parseTags,
  detailsChanged,
  sameFields,
  saveDraft,
  splitTitleHeading,
  withTitleHeading,
  suggestPathFromTitle,
  toggleWrap,
  wordStats,
  type DraftFields,
  type LinkablePage,
  type StoredDraft,
  type UnsavedEdits,
} from '../ui/editor-logic';
import { PresenceAvatars } from '../live/PresenceAvatars';
import { changeAffectsEditor, describePageChange } from '../live/presence-logic';
import { usePagePresence } from '../live/usePagePresence';
import { useLiveEditor } from '../live/useLiveEditor';
import { CanvasCursorMarkers, MarkdownCursorOverlay } from '../live/RemoteCursors';
import { blockRanges, offsetInBlock } from '../live/cursor-geometry';
import type { RichFocusTarget } from './RichTextField';
import { PersonName } from './PersonName';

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

/** Puts the caret at the start of the visual editor's first block, ready to type. */
function focusFirstBlock(canvas: HTMLElement | null): void {
  const first = canvas?.querySelector<HTMLElement>('[data-block-id]');
  // The block may be showing its rendered preview; focusing that edits it.
  const field = first?.querySelector<RichFocusTarget>(
    '[data-field], [data-rich-field], [data-primary-field], textarea, input[type="text"], .live-preview',
  );
  if (!field) return;
  if (field.__richFocus) {
    field.__richFocus(0);
    return;
  }
  field.focus();
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) field.setSelectionRange(0, 0);
}

export function PageEditor({
  mode,
  theme = 'light',
  docWidth = 'comfortable',
  onToggleDocWidth,
  initialPathPrefix,
  initialPage,
  initialTemplateId,
  initialContent,
  spaces = ['default'],
  pages = [],
  onOpenMobileNav,
  onSaved,
  onCancel,
  onDirtyChange,
}: {
  mode: 'create' | 'edit';
  theme?: ThemeMode;
  docWidth?: DocWidthMode;
  onToggleDocWidth?: () => void;
  /** Folder a new page starts in, or the whole path it should be saved at. */
  initialPathPrefix?: string;
  initialPage?: PageReadResponse;
  /** Optional starter template id to pre-fill when creating a page. */
  initialTemplateId?: string;
  /** Optional initial body content (e.g., pre-linked page from activation strip). */
  initialContent?: string;
  /** Available top-level spaces for the inline Space picker in create mode. */
  spaces?: string[];
  /** Pages offered when typing `[[` to link. */
  pages?: LinkablePage[];
  onOpenMobileNav?: () => void;
  onSaved: (pagePath: string) => void;
  onCancel: () => void;
  /** Reports whether the form differs from what was loaded, so leaving can warn first. */
  onDirtyChange?: (unsaved: UnsavedEdits) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Simple mode keeps the editor to the title, the Visual canvas, tags and Save; Developer
  // mode adds the Git path, SLA, commit note, and the Markdown and Split views.
  const developerMode = useDeveloperMode();
  const initialTemplate = mode === 'create' ? findPageTemplate(initialTemplateId) : undefined;
  // The title field stands in for the body's leading `# H1`, so the editor
  // matches the reader; saving writes the H1 back from the title.
  const loadedBody = useRef(splitTitleHeading(initialPage?.content_markdown ?? '')).current;
  const keepTitleHeading = mode === 'create' || loadedBody.hasHeading;
  // A whole path (from a link to a page that isn't there yet) also names the page.
  const newPagePath = mode === 'create' && initialPathPrefix?.endsWith('.md') ? initialPathPrefix : null;
  const initialFields = useRef<DraftFields>({
    pagePath: initialPage?.page_path ?? initialPathPrefix ?? 'wiki/default/',
    title: initialPage?.frontmatter.title ?? (newPagePath ? titleFromPath(newPagePath) : ''),
    pageType: initialPage?.frontmatter.page_type ?? initialTemplate?.pageType ?? 'note',
    status: initialPage?.frontmatter.status ?? 'active',
    tagsText: (initialPage?.frontmatter.tags ?? []).join(', '),
    content: mode === 'create' ? (initialContent ?? initialTemplate?.markdown ?? '') : loadedBody.body,
    changeSummary: '',
    properties: { ...(initialPage?.frontmatter.properties ?? {}) },
    relations: (initialPage?.frontmatter.relations ?? []).map((r) => ({ rel: r.rel, to: r.to })),
    reviewIntervalDays:
      initialPage?.frontmatter.review_interval_days !== undefined
        ? String(initialPage.frontmatter.review_interval_days)
        : '',
    codePathsText: (initialPage?.frontmatter.code_paths ?? []).join('\n'),
    zone: initialPage?.frontmatter.zone ?? ((initialPage?.page_path ?? initialPathPrefix ?? '').startsWith('docs/') ? 'docs' : 'wiki'),
    visibility: initialPage?.frontmatter.visibility ?? 'private',
    devDocsSpecSource: initialPage?.frontmatter.dev_docs?.spec_source ?? '',
    devDocsOperationId: initialPage?.frontmatter.dev_docs?.operation_id ?? '',
    devDocsMethod: initialPage?.frontmatter.dev_docs?.method ?? '',
    devDocsPath: initialPage?.frontmatter.dev_docs?.path ?? '',
    devDocsVersion: initialPage?.frontmatter.dev_docs?.version ?? '',
  }).current;
  const [pagePath, setPagePath] = useState(initialFields.pagePath);
  const [pathTouched, setPathTouched] = useState(mode === 'edit' || newPagePath !== null);
  const [title, setTitle] = useState(initialFields.title);
  const [pageType, setPageType] = useState(initialFields.pageType);
  const [status, setStatus] = useState(initialFields.status);
  const [tagsText, setTagsText] = useState(initialFields.tagsText);
  const [content, setContent] = useState(initialFields.content);
  const [changeSummary, setChangeSummary] = useState(initialFields.changeSummary);
  const [properties, setProperties] = useState(initialFields.properties);
  const [relations, setRelations] = useState(initialFields.relations);
  const [reviewIntervalDays, setReviewIntervalDays] = useState(initialFields.reviewIntervalDays ?? '');
  const [codePathsText, setCodePathsText] = useState(initialFields.codePathsText ?? '');
  const [zone, setZone] = useState<'wiki' | 'docs'>(initialFields.zone ?? 'wiki');
  const [visibility, setVisibility] = useState<'private' | 'public'>(initialFields.visibility ?? 'private');
  const [devDocsSpecSource, setDevDocsSpecSource] = useState(initialFields.devDocsSpecSource ?? '');
  const [devDocsOperationId, setDevDocsOperationId] = useState(initialFields.devDocsOperationId ?? '');
  const [devDocsMethod, setDevDocsMethod] = useState(initialFields.devDocsMethod ?? '');
  const [devDocsPath, setDevDocsPath] = useState(initialFields.devDocsPath ?? '');
  const [devDocsVersion, setDevDocsVersion] = useState(initialFields.devDocsVersion ?? '');
  const inspector = useDocumentPanel(developerMode);
  const [uploadingImage, setUploadingImage] = useState(false);
  const markdownFileInputRef = useRef<HTMLInputElement>(null);
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [issues, setIssues] = useState<OntologyIssue[]>([]);
  const [checking, setChecking] = useState(false);
  const [baseRevision, setBaseRevision] = useState<string | null>(initialPage?.revision ?? null);
  const [chosenView, setEditorView] = useState<EditorView>('canvas');
  const editorView: EditorView = developerMode ? chosenView : 'canvas';
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [triedSave, setTriedSave] = useState(false);
  const [conflict, setConflict] = useState<PageReadResponse | null>(null);
  const [showTheirs, setShowTheirs] = useState(false);
  // Who else has this page open, and word when someone saves it while we edit.
  const live = usePagePresence(mode === 'edit' ? (initialPage?.page_id ?? null) : null, 'editing', { doc: true });
  const [loadingNewer, setLoadingNewer] = useState(false);
  const canvasWrapRef = useRef<HTMLDivElement>(null);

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
    codePathsText,
    zone,
    visibility,
    devDocsSpecSource,
    devDocsOperationId,
    devDocsMethod,
    devDocsPath,
    devDocsVersion,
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
            content_markdown: keepTitleHeading ? withTitleHeading(title || 'Untitled', content) : content,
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

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // ---- On-device draft: survives a closed tab, a crash or a lost connection ----
  const key = draftKey(mode, initialPage?.page_path ?? '');
  const [pendingDraft, setPendingDraft] = useState<StoredDraft | null>(() => {
    const found = loadDraft(key) ?? (mode === 'create' ? loadDraft(EARLIER_DRAFT_KEY) : null);
    return found && !sameFields(found.fields, initialFields) ? found : null;
  });
  const pendingDraftRef = useRef(pendingDraft);
  pendingDraftRef.current = pendingDraft;
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);

  useEffect(() => {
    // Writing on a new page answers the offer to go back to an older draft. The older one is put aside.
    if (pendingDraft && dirty && mode === 'create' && saveDraft(EARLIER_DRAFT_KEY, pendingDraft)) {
      setPendingDraft(null);
      return;
    }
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
  }, [key, dirty, pendingDraft, baseRevision, pagePath, title, pageType, status, tagsText, content, changeSummary, propertiesJson, relationsJson, reviewIntervalDays, codePathsText]);

  // The title grows to the lines it needs, also when the editor's width changes.
  const titleRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [title]);

  // Leaving inside the app means they chose to discard (the app asks first); closing the tab keeps it.
  useEffect(
    () => () => {
      if (!pendingDraftRef.current) clearDraft(key);
    },
    [key],
  );

  // Shared live with everyone else editing this page: body, title, type, status and tags.
  const liveTags = parseTags(tagsText);
  const liveEditor = useLiveEditor(
    live.connection,
    { title, body: content, pageType, status, tags: liveTags },
    {
      pristine: !dirty && !pendingDraft,
      me: live.self ? { name: live.self.name, color: live.self.color, key: live.self.user_key } : null,
      onRemote: (next) => {
        setContent(next.body);
        setTitle(next.title);
        setPageType(next.pageType);
        setStatus(next.status);
        setTagsText((prev) => {
          const had = parseTags(prev);
          return had.length === next.tags.length && had.every((t, i) => t === next.tags[i]) ? prev : next.tags.join(', ');
        });
      },
      onBase: (revision) => setBaseRevision(revision),
    },
  );

  // Live edits are a shared draft kept on the server (as in Confluence): leaving loses nothing, so
  // there's nothing to warn about, except for the details the shared draft doesn't carry.
  // Only Save writes to Git; Discard draft throws the draft away.
  const liveDraft = mode === 'edit' && liveEditor.active && liveEditor.canEdit;
  const detailsUnsaved = liveDraft && detailsChanged(fields, initialFields);
  // Cut off from the server, the newest typing is only in this tab.
  const cutOff = liveDraft && !live.connected;
  const losesOnLeave: UnsavedEdits = !dirty ? false : !liveDraft || cutOff ? 'all' : detailsUnsaved ? 'details' : false;
  useEffect(() => {
    onDirtyChange?.(losesOnLeave);
  }, [losesOnLeave, onDirtyChange]);
  const editingWithOthers = liveEditor.active && live.others.some((m) => m.state === 'editing');
  const [discarding, setDiscarding] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [templatesDismissed, setTemplatesDismissed] = useState(false);
  const activeSpace = spaceOfPath(pagePath);
  const availableSpaces = Array.from(new Set([...spaces, activeSpace])).sort((a, b) => a.localeCompare(b));

  function discardLiveDraft() {
    if (!live.connection) return;
    setDiscardConfirmOpen(true);
  }

  async function confirmDiscardLiveDraft() {
    setDiscardConfirmOpen(false);
    if (!live.connection) return;
    setDiscarding(true);
    try {
      const res = await live.connection.action('discard');
      if (res.status !== 204) setError(res.body?.message ?? 'The draft couldn’t be discarded. Try again in a moment.');
      else {
        clearDraft(key);
        // The shared draft goes back to the saved page by itself; the details only live here.
        setProperties(initialFields.properties);
        setRelations(initialFields.relations);
        setReviewIntervalDays(initialFields.reviewIntervalDays ?? '');
        setCodePathsText(initialFields.codePathsText ?? '');
        setChangeSummary(initialFields.changeSummary);
      }
    } finally {
      setDiscarding(false);
    }
  }

  /** Tells the others where the caret is in the visual editor (which block, and where in it). */
  function reportCanvasCaret() {
    const wrap = canvasWrapRef.current;
    const el = document.activeElement;
    if (!wrap || !(el instanceof HTMLElement) || !wrap.contains(el)) return;
    // A plain text field, or a rich-text field (which says where its caret is in Markdown).
    let field: { value: string; caret: number } | null = null;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      field = { value: el.value, caret: el.selectionStart ?? 0 };
    } else {
      const rich = el.closest<RichFocusTarget>('.ProseMirror');
      field = rich?.__richCaret?.() ?? null;
    }
    if (!field) return;
    const block = el.closest<HTMLElement>('[data-block-id]');
    if (!block) return;
    const index = [...wrap.querySelectorAll<HTMLElement>('[data-block-id]')].indexOf(block);
    if (index < 0) return;
    const item = el.closest<HTMLElement>('[data-item-index]')?.dataset.itemIndex;
    const at = offsetInBlock(blockRanges(content), index, field.value, field.caret, item === undefined ? undefined : Number(item));
    liveEditor.setCursor({ anchor: at, head: at });
  }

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
    setCodePathsText(f.codePathsText ?? '');
  }

  function restoreDraft() {
    if (!pendingDraft) return;
    const draft = pendingDraft.fields;
    // Drafts saved before the editor hid the H1 still carry it.
    const split = splitTitleHeading(draft.content);
    applyFields(
      keepTitleHeading && split.heading === draft.title.trim() ? { ...draft, content: split.body } : draft,
    );
    setPathTouched(true);
    // Keep the revision the draft started from, so a newer save shows up as a conflict, not a silent overwrite.
    if (mode === 'edit' && pendingDraft.baseRevision) setBaseRevision(pendingDraft.baseRevision);
    if (mode === 'create') clearDraft(EARLIER_DRAFT_KEY);
    setPendingDraft(null);
  }

  function discardDraft() {
    clearDraft(key);
    if (mode === 'create') clearDraft(EARLIER_DRAFT_KEY);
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
      if (titleMissing || pathProblem) {
        if (!titleMissing && pathProblem && developerMode) inspector.setOpen(true);
        return;
      }
      setError(null);
      setSaving(true);
      const tags = parseTags(tagsText);
      const parsedInterval = reviewIntervalDays ? Number.parseInt(reviewIntervalDays, 10) : undefined;
      const devDocs =
        devDocsSpecSource.trim() || devDocsOperationId.trim() || devDocsMethod.trim() || devDocsPath.trim() || devDocsVersion.trim()
          ? {
              ...(devDocsSpecSource.trim() ? { spec_source: devDocsSpecSource.trim() } : {}),
              ...(devDocsOperationId.trim() ? { operation_id: devDocsOperationId.trim() } : {}),
              ...(devDocsMethod.trim() ? { method: devDocsMethod.trim() as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' } : {}),
              ...(devDocsPath.trim() ? { path: devDocsPath.trim() } : {}),
              ...(devDocsVersion.trim() ? { version: devDocsVersion.trim() } : {}),
            }
          : undefined;
      const bodyToSave = keepTitleHeading
        ? withTitleHeading(title, content)
        : content.trim()
          ? content
          : `# ${title.trim()}\n`;
      try {
        if (mode === 'create') {
          const res = await api.createPage({
            page_path: pathCheck.ok ? pathCheck.path : pagePath.trim(),
            title: title.trim(),
            zone,
            visibility,
            ...(devDocs ? { dev_docs: devDocs } : {}),
            page_type: pageType,
            status,
            tags,
            code_paths: parseCodePaths(codePathsText),
            content_markdown: bodyToSave,
            change_summary: changeSummary.trim() || undefined,
            properties,
            relations: cleanRelations(relations),
            ...(parsedInterval ? { review_interval_days: parsedInterval } : {}),
          });
          clearDraft(key);
          onSaved(res.page_path);
        } else if (!revisionOverride && liveEditor.active && liveEditor.canEdit && live.connection) {
          // Live: the server saves one moment of the shared text, so others' typing is included
          // and nothing typed during the save is lost.
          const res = await live.connection.action('save', {
            change_summary: changeSummary.trim() || undefined,
            properties,
            relations: cleanRelations(relations),
            code_paths: parseCodePaths(codePathsText),
            review_interval_days: parsedInterval ?? null,
          });
          if (res.status === 200) {
            clearDraft(key);
            setConflict(null);
            onSaved(res.body.page_path ?? initialPage!.page_path);
          } else if (res.status === 409) {
            throw new ApiError(409, { code: 'REVISION_CONFLICT', message: res.body?.message, details: res.body?.details });
          } else {
            throw new ApiError(res.status || 503, {
              code: res.body?.code,
              message: res.body?.message ?? 'The live page couldn’t be saved. Your text is still here.',
              details: res.body?.details,
            });
          }
        } else {
          const res = await api.updatePage({
            page_path: initialPage!.page_path,
            expected_revision: revisionOverride ?? baseRevision ?? initialPage!.revision,
            title: title.trim(),
            zone,
            visibility,
            ...(devDocs ? { dev_docs: devDocs } : {}),
            page_type: pageType,
            status,
            tags,
            code_paths: parseCodePaths(codePathsText),
            content_markdown: bodyToSave,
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
          if (found.length) inspector.setOpen(true);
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
    [baseRevision, changeSummary, codePathsText, content, developerMode, initialPage, inspector.setOpen, keepTitleHeading, key, mode, onSaved, pagePath, pageType, pathCheck, pathProblem, properties, relations, reviewIntervalDays, status, tagsText, title, titleMissing, liveEditor.active, liveEditor.canEdit, live.connection],
  );

  /** Opens the usual compare-and-choose panel as soon as someone else saves, not at our next save. */
  async function reviewNewerVersion() {
    if (!initialPage) return;
    setLoadingNewer(true);
    try {
      setConflict(await api.readPage(initialPage.page_path));
      setShowTheirs(true);
      live.dismissChange();
    } catch {
      setError('The newer version couldn’t be loaded. Your text is still here; try again in a moment.');
    } finally {
      setLoadingNewer(false);
    }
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
      content: keepTitleHeading
        ? splitTitleHeading(conflict.content_markdown).body
        : conflict.content_markdown,
      changeSummary: '',
      properties: { ...(conflict.frontmatter.properties ?? {}) },
      relations: (conflict.frontmatter.relations ?? []).map((r) => ({ rel: r.rel, to: r.to })),
      reviewIntervalDays:
        conflict.frontmatter.review_interval_days !== undefined
          ? String(conflict.frontmatter.review_interval_days)
          : '',
      codePathsText: (conflict.frontmatter.code_paths ?? []).join('\n'),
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
      // With text selected, ⌘K links it, as in most editors. Without a
      // selection it falls through to the app and opens search.
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) return;
      e.preventDefault();
      e.stopPropagation();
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
    : cutOff
    ? 'Reconnecting…'
    : liveDraft && dirty
      ? detailsUnsaved
        ? 'Details not saved yet'
        : 'Shared draft'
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
      aria-label={label}
      title={label}
      aria-pressed={editorView === view}
      className={`${extra || 'inline-flex'} items-center justify-center gap-1.5 size-9 sm:size-auto sm:px-3 sm:py-1.5 text-xs font-medium rounded-sm transition-colors cursor-pointer ${
        editorView === view
          ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
          : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
      }`}
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );

  const toolButton = (label: string, shortcut: string | null, onClick: () => void, Icon: typeof Bold) => (
    <button
      type="button"
      onClick={onClick}
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      title={shortcut ? `${label} · ${shortcut}` : label}
      className="p-1.5 rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );

  const showTitleError = triedSave && titleMissing;
  const effectiveContent = content.trim() ? content : ' ';

  return (
    <form
      onSubmit={(e) => e.preventDefault()}
      noValidate
      aria-label={mode === 'create' ? 'New page' : `Editing ${initialFields.title || 'page'}`}
      className="flex-1 min-h-0 flex flex-col lg:h-full bg-[var(--bg-canvas)] overflow-x-clip"
    >
      <header className="min-h-[52px] sticky top-0 z-20 border-b border-[var(--border-subtle)] px-2 sm:px-4 lg:px-6 py-1 flex items-center justify-between flex-wrap gap-1 sm:gap-2 bg-[var(--bg-canvas)]/92 backdrop-blur-md shrink-0">
        <div className="flex items-center gap-1 sm:gap-2.5 min-w-0">
          {onOpenMobileNav && (
            <button
              type="button"
              onClick={onOpenMobileNav}
              className="lg:hidden p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm cursor-pointer shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
          )}

          <nav aria-label="Editor breadcrumb" className="hidden xl:flex items-center gap-1.5 text-sm text-[var(--ink-muted)] min-w-0">
            <span className="truncate">{mode === 'create' ? 'New Document' : 'Editing'}</span>
            {(mode === 'edit' || title.trim()) && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                <span className="text-[var(--ink-primary)] font-medium truncate max-w-[200px]">
                  {title.trim() || initialPage?.frontmatter.title || 'Untitled'}
                </span>
              </>
            )}
          </nav>

          {developerMode && (
            <div
              role="group"
              aria-label="Editor layout"
              className="inline-flex rounded-sm bg-[var(--bg-subtle)] p-0.5 shrink-0"
            >
              {viewButton('canvas', 'Visual', LayoutList)}
              {viewButton('markdown', 'Markdown', PencilLine)}
              {viewButton('split', 'Split', Columns2, 'hidden lg:inline-flex')}
            </div>
          )}
        </div>

        <div className="ml-auto flex items-center gap-0.5 sm:gap-2 shrink-0">
          {liveEditor.active && live.others.length > 0 && (
            <span
              title="Everyone here sees each other's edits as they type"
              className="hidden sm:inline-flex items-center gap-1 text-2xs font-medium text-[var(--status-green)]"
              data-testid="live-badge"
            >
              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--status-green)] motion-safe:animate-pulse" />
              Live
            </span>
          )}
          <PresenceAvatars members={live.others} className="mr-1" />
          <span
            title={
              detailsUnsaved
                ? 'Properties, relations, tracked code, the review interval and the change note are kept only when you save.'
                : liveDraft && dirty
                ? 'Everyone editing sees these changes, and they’re kept if you leave. They reach the page’s history, and agents, when someone saves.'
                : undefined
            }
            aria-live="polite"
            className={`hidden sm:inline-flex items-center gap-1.5 text-2xs mr-1 ${
              dirty ? 'text-[var(--status-amber)]' : 'text-[var(--ink-muted)]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full ${dirty ? 'bg-[var(--status-amber)]' : 'bg-[var(--ink-faint)]'}`}
            />
            {saveState}
          </span>
          {liveDraft && dirty && (
            <button
              type="button"
              onClick={() => void discardLiveDraft()}
              disabled={discarding}
              title={editingWithOthers ? 'Throw away the shared draft for everyone' : 'Throw away the unsaved changes'}
              aria-label={discarding ? 'Discarding…' : 'Discard draft'}
              className="inline-flex items-center justify-center gap-1 size-10 sm:size-auto sm:px-2.5 sm:py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--status-red)] hover:bg-[var(--bg-hover)] rounded-sm transition cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5 md:hidden" aria-hidden="true" />
              <span className="hidden md:inline">{discarding ? 'Discarding…' : 'Discard draft'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel"
            className="inline-flex items-center justify-center gap-1 size-10 sm:size-auto sm:px-2.5 sm:py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Cancel</span>
          </button>
          <button
            type="button"
            disabled={saving}
            aria-disabled={!canSave}
            aria-label={saving ? 'Saving…' : mode === 'create' ? 'Create page' : 'Save changes'}
            onClick={() => void saveDocument()}
            title={`Save · ${MOD}S`}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium btn-lit disabled:opacity-50 aria-disabled:opacity-60 rounded-sm transition cursor-pointer"
          >
            <span className="hidden sm:inline">{saving ? 'Saving…' : mode === 'create' ? 'Create page' : 'Save changes'}</span>
            <span className="sm:hidden">{saving ? 'Saving…' : mode === 'create' ? 'Create' : 'Save'}</span>
          </button>
          {onToggleDocWidth && editorView !== 'split' && !showTheirs && (
            <button
              type="button"
              aria-pressed={docWidth === 'wide'}
              aria-label={docWidth === 'wide' ? 'Switch to standard page width' : 'Switch to full page width'}
              title={docWidth === 'wide' ? 'Standard width' : 'Full width'}
              onClick={onToggleDocWidth}
              className={`hidden xl:grid place-items-center p-1.5 rounded-sm transition-colors cursor-pointer ${
                docWidth === 'wide'
                  ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {docWidth === 'wide' ? (
                <Minimize2 className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Maximize2 className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            aria-pressed={inspector.open}
            onClick={inspector.toggle}
            title="Toggle document details"
            aria-label={issues.length ? `Toggle document details, ${issues.length} issues` : 'Toggle document details'}
            className={`relative grid place-items-center size-10 sm:size-auto sm:p-1.5 rounded-sm transition-colors cursor-pointer ${
              inspector.open
                ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <PanelRight className="w-4 h-4" aria-hidden="true" />
            {issues.length > 0 && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 min-w-4 text-2xs px-1 rounded-full bg-[var(--status-red)] text-[var(--bg-canvas)]"
              >{issues.length}</span>
            )}
          </button>
        </div>
      </header>

      {/* Main Writing Canvas + Right Document Inspector */}
      <div className="flex-1 min-h-0 flex flex-col xl:flex-row lg:overflow-hidden">
        <div className="document-surface flex-1 min-w-0 lg:overflow-y-auto app-scroll">
          <div
            className={`${
              editorView === 'split' || showTheirs
                ? 'max-w-[1360px] doc-wide'
                : docWidth === 'wide'
                  ? 'max-w-[1200px] doc-wide'
                  : 'max-w-[880px]'
            } mx-auto px-6 sm:px-10 lg:px-12 pt-9 pb-24 space-y-5 transition-[max-width] duration-200`}
          >
            {pendingDraft && (
              <div
                role="status"
                className="flex flex-wrap items-center gap-3 p-3.5 rounded-lg text-xs text-[var(--ink-secondary)] bg-[var(--bg-subtle)] border border-[var(--border-default)]"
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
                  className="px-3 py-1.5 rounded-sm font-medium btn-lit cursor-pointer"
                >
                  Restore edits
                </button>
                <button
                  type="button"
                  onClick={discardDraft}
                  className="px-3 py-1.5 rounded-sm font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Discard
                </button>
              </div>
            )}

            {!conflict && changeAffectsEditor(live.lastChange, baseRevision, saving) && live.lastChange && (
              <div
                role="status"
                data-testid="live-change-notice"
                className="flex flex-wrap items-center gap-3 p-3.5 rounded-lg text-xs text-[var(--ink-secondary)] bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)]"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 text-[var(--status-amber)]" aria-hidden="true" />
                <span className="flex-1 min-w-[200px]">
                  <span className="font-semibold text-[var(--ink-primary)]">{describePageChange(live.lastChange)}</span>{' '}
                  {live.lastChange.operation === 'delete'
                    ? 'Your text is still here. Copy anything you want to keep before leaving.'
                    : 'Your text is still here. Look at their version now, so your save doesn’t overwrite it.'}
                </span>
                {live.lastChange.operation !== 'delete' && (
                  <button
                    type="button"
                    onClick={() => void reviewNewerVersion()}
                    disabled={loadingNewer}
                    className="px-3 py-1.5 rounded-sm font-medium btn-lit disabled:opacity-50 cursor-pointer"
                  >
                    {loadingNewer ? 'Loading…' : 'Compare versions'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={live.dismissChange}
                  className="px-3 py-1.5 rounded-sm font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Not now
                </button>
              </div>
            )}

            {conflict && (
              <div
                role="alert"
                className="space-y-3 p-4 rounded-lg text-xs text-[var(--ink-secondary)] bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--status-amber)]" aria-hidden="true" />
                  <p>
                    <span className="font-semibold text-[var(--ink-primary)]">
                      Someone saved a newer version while you were editing.
                    </span>{' '}
                    Your text is still here. Compare the two, then keep yours on top or switch to theirs.
                    {conflict.frontmatter.last_modified_by?.actor && (
                      <>
                        {' '}
                        Last saved by <PersonName id={conflict.frontmatter.last_modified_by.actor} />.
                      </>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 pl-6">
                  <button
                    type="button"
                    onClick={() => setShowTheirs((v) => !v)}
                    aria-expanded={showTheirs}
                    className="px-3 py-1.5 rounded-sm font-medium border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    {showTheirs ? 'Hide newer version' : 'Compare with newer version'}
                  </button>
                  <button
                    type="button"
                    onClick={saveMineOnTop}
                    disabled={saving}
                    className="px-3 py-1.5 rounded-sm font-medium btn-lit disabled:opacity-50 cursor-pointer"
                  >
                    Save mine on top
                  </button>
                  <button
                    type="button"
                    onClick={takeTheirs}
                    className="px-3 py-1.5 rounded-sm font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    Use their version
                  </button>
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 rounded-lg text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {/* Inline Space picker + starter template strip (create mode, both Simple & Developer modes) */}
            {mode === 'create' && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
                    <Folder className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Space</span>
                  </span>
                  {creatingSpace ? (
                    <div className="inline-flex items-center gap-1.5">
                      <input
                        type="text"
                        value={newSpaceName}
                        onChange={(e) => setNewSpaceName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const slug = slugifySpace(newSpaceName);
                            setPagePath(replaceSpaceInPath(pagePath, slug));
                            setCreatingSpace(false);
                            setNewSpaceName('');
                          } else if (e.key === 'Escape') {
                            setCreatingSpace(false);
                            setNewSpaceName('');
                          }
                        }}
                        placeholder="e.g. product"
                        autoFocus
                        aria-label="New space name"
                        className="px-2 py-0.5 text-xs rounded-sm bg-[var(--bg-card)] border border-[var(--accent)] text-[var(--ink-primary)] focus:outline-none w-32"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const slug = slugifySpace(newSpaceName);
                          setPagePath(replaceSpaceInPath(pagePath, slug));
                          setCreatingSpace(false);
                          setNewSpaceName('');
                        }}
                        className="px-2 py-0.5 text-2xs font-medium rounded-sm btn-lit cursor-pointer"
                      >
                        Use
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCreatingSpace(false);
                          setNewSpaceName('');
                        }}
                        className="px-1.5 py-0.5 text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1">
                      {availableSpaces.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          aria-pressed={activeSpace === sp}
                          onClick={() => setPagePath(replaceSpaceInPath(pagePath, sp))}
                          className={`px-2.5 py-1 rounded-sm text-xs font-medium transition-colors cursor-pointer ${
                            activeSpace === sp
                              ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                              : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {formatSpaceName(sp)}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setCreatingSpace(true)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-sm text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                        <span>New space</span>
                      </button>
                    </div>
                  )}
                </div>

                {!templatesDismissed && !content.trim() && !title.trim() && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--ink-muted)] mr-1">
                      Start from
                    </span>
                    {PAGE_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          setPageType(tpl.pageType);
                          setContent(tpl.markdown);
                        }}
                        className="px-2.5 py-1 rounded-sm text-xs font-medium hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        {tpl.label}
                      </button>
                    ))}
                    {(schema?.extension_templates ?? []).map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        title={tpl.description ?? `${tpl.title} (${tpl.extension_id})`}
                        onClick={() => {
                          const today = new Date().toISOString().slice(0, 10);
                          setPageType(tpl.page_type);
                          setContent(
                            tpl.markdown
                              .replaceAll('{{title}}', title.trim() || tpl.title)
                              .replaceAll('{{date}}', today),
                          );
                        }}
                        className="px-2.5 py-1 rounded-sm text-xs font-medium hover:bg-[var(--bg-hover)] text-[var(--accent)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        {tpl.title}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setTemplatesDismissed(true)}
                      aria-label="Hide templates"
                      className="p-1 text-[var(--ink-faint)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Pure Uninterrupted Document Title */}
            <div>
              <label htmlFor="editor-title" className="sr-only">
                Page title
              </label>
              <textarea
                id="editor-title"
                ref={titleRef}
                rows={1}
                autoFocus={mode === 'create'}
                value={title}
                onChange={(e) => {
                  // It wraps like the title on the page, but a title is still one line.
                  const next = e.target.value.replace(/\s*[\r\n]+\s*/g, ' ');
                  setTitle(next);
                  if (mode === 'create' && !pathTouched) {
                    setPagePath(suggestPathFromTitle(pagePath, next));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (editorView === 'canvas') {
                      focusFirstBlock(canvasWrapRef.current);
                    } else {
                      textareaRef.current?.focus();
                    }
                  }
                }}
                placeholder={initialTemplate?.titlePlaceholder ?? 'Untitled document'}
                required
                aria-invalid={showTitleError || undefined}
                aria-describedby={showTitleError ? 'editor-title-error' : undefined}
                className="block w-full resize-none overflow-hidden text-xl sm:text-display font-semibold tracking-[-0.03em] leading-[1.15] bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none"
              />
              {showTitleError && (
                <p id="editor-title-error" className="mt-1.5 text-xs text-[var(--status-red)]">
                  Add a title before saving.
                </p>
              )}
              {!developerMode && triedSave && pathProblem && (
                <p role="alert" className="mt-1.5 text-xs text-[var(--status-red)]">
                  This title can’t be used as a page address yet: {pathProblem} Try a different title, or turn
                  on Developer mode to set the address yourself.
                </p>
              )}
            </div>

            <div className={showTheirs && conflict ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 items-start' : ''}>
              <div className="min-w-0">
                {editorView === 'canvas' ? (
                  <div
                    ref={canvasWrapRef}
                    className="relative"
                    onSelect={reportCanvasCaret}
                    onFocusCapture={() => requestAnimationFrame(reportCanvasCaret)}
                    onKeyUp={reportCanvasCaret}
                    onMouseUp={() => requestAnimationFrame(reportCanvasCaret)}
                  >
                    <LivingCanvas
                      markdown={content}
                      theme={theme}
                      onChange={setContent}
                      pages={pages}
                      onUploadImage={handleUploadImage}
                      workspace={currentWorkspace}
                    />
                    <CanvasCursorMarkers containerRef={canvasWrapRef} cursors={liveEditor.cursors} markdown={content} />
                  </div>
                ) : (
                  <div
                    className={
                      editorView === 'split' && !showTheirs
                        ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 items-start'
                        : 'space-y-4'
                    }
                  >
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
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
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-sm text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                        >
                          <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{uploadingImage ? 'Uploading…' : 'Image'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            insertSnippet(
                              '\n<!-- distral:lock -->\n',
                              '\n<!-- /distral:lock -->\n',
                              'Protected policy statement.',
                            )
                          }
                          aria-label="Insert human lock section, which AI edits can't change"
                          title="Insert human lock section"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-sm text-2xs font-medium text-[var(--status-amber)] hover:bg-[var(--status-amber-bg)] cursor-pointer"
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
                          onSelect={(e) =>
                            liveEditor.setCursor({
                              anchor: e.currentTarget.selectionStart ?? 0,
                              head: e.currentTarget.selectionEnd ?? 0,
                            })
                          }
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
                          className="field-grow app-scroll p-4 text-sm font-mono bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none leading-relaxed resize-none w-full"
                        />
                        <MarkdownCursorOverlay textareaRef={textareaRef} cursors={liveEditor.cursors} value={content} />
                        {wikilinks.menu}
                      </div>
                    </div>

                    {editorView === 'split' && !showTheirs && (
                      <div className="p-6 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg min-h-[24rem]">
                        <MarkdownRenderer markdown={effectiveContent} theme={theme} workspace={currentWorkspace} />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {showTheirs && conflict && (
                <section
                  aria-label="Newer version, read only"
                  className="rounded-lg border border-[var(--status-amber-border)] bg-[var(--bg-card)] overflow-hidden"
                >
                  <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--status-amber-bg)] text-2xs font-medium text-[var(--ink-secondary)]">
                    Newer version of {conflict.frontmatter.title}, read only
                  </div>
                  <pre className="app-scroll max-h-[70vh] overflow-auto p-4 text-xs font-mono whitespace-pre-wrap text-[var(--ink-secondary)]">
                    {conflict.content_markdown}
                  </pre>
                </section>
              )}
            </div>
          </div>
        </div>

        {/* Right Document Details Inspector */}
        <DocumentPanel panel={inspector} name="Document details">
          <aside
            aria-label="Document details"
            className="w-full xl:w-[292px] shrink-0 border-t xl:border-t-0 xl:border-l border-[var(--border-subtle)] px-5 py-6 space-y-5 text-xs xl:overflow-y-auto app-scroll"
          >
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
              <h2 className="hidden xl:block text-xs font-medium text-[var(--ink-muted)]">
                Document details
              </h2>
              <span className="text-2xs tabular text-[var(--ink-muted)]">
                {stats.words.toLocaleString()} {stats.words === 1 ? 'word' : 'words'}
                {stats.minutes > 0 && ` · ${stats.minutes}m`}
              </span>
            </div>

            {mode === 'create' && developerMode && (
              <div className="space-y-1.5">
                <label className="block text-2xs font-medium text-[var(--ink-secondary)]">
                  Git path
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
                    className={`mt-1 w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border font-mono text-2xs text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)] ${
                      pathProblem && (pathTouched || triedSave)
                        ? 'border-[var(--status-red-border)]'
                        : 'border-[var(--border-subtle)] focus:border-[var(--accent)]'
                    }`}
                  />
                </label>
                <p
                  id="editor-path-hint"
                  className={`text-2xs leading-snug ${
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
                </p>
              </div>
            )}

            <div className="grid grid-cols-[64px_1fr] gap-y-2.5 gap-x-2 items-center">
              <label htmlFor="inspector-type" className="text-2xs font-medium text-[var(--ink-muted)]">
                Type
              </label>
              <select
                id="inspector-type"
                value={pageType}
                onChange={(e) => setPageType(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium focus:outline-none focus:border-[var(--accent)] cursor-pointer"
              >
                {(pageTypes.includes(pageType) ? pageTypes : [pageType, ...pageTypes]).map((pt) => (
                  <option key={pt} value={pt}>
                    {pt}
                  </option>
                ))}
              </select>

              <label htmlFor="inspector-status" className="text-2xs font-medium text-[var(--ink-muted)]">
                Status
              </label>
              <select
                id="inspector-status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium focus:outline-none focus:border-[var(--accent)] cursor-pointer"
              >
                {STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>

              <label htmlFor="inspector-zone" className="text-2xs font-medium text-[var(--ink-muted)]">
                Zone
              </label>
              <select
                id="inspector-zone"
                value={zone}
                onChange={(e) => setZone(e.target.value as 'wiki' | 'docs')}
                className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium focus:outline-none focus:border-[var(--accent)] cursor-pointer"
              >
                <option value="wiki">wiki (internal)</option>
                <option value="docs">docs (developer)</option>
              </select>

              <label htmlFor="inspector-visibility" className="text-2xs font-medium text-[var(--ink-muted)]">
                Visibility
              </label>
              <select
                id="inspector-visibility"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as 'private' | 'public')}
                className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium focus:outline-none focus:border-[var(--accent)] cursor-pointer"
              >
                <option value="private">private</option>
                <option value="public">public</option>
              </select>

              {(zone === 'docs' || developerMode) && (
                <>
                  <label htmlFor="inspector-spec-source" className="text-2xs font-medium text-[var(--ink-muted)]">
                    OpenAPI spec
                  </label>
                  <input
                    id="inspector-spec-source"
                    type="text"
                    value={devDocsSpecSource}
                    onChange={(e) => setDevDocsSpecSource(e.target.value)}
                    placeholder="docs/specs/api.yaml"
                    className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--ink-primary)]"
                  />
                  <label htmlFor="inspector-op-id" className="text-2xs font-medium text-[var(--ink-muted)]">
                    Operation ID
                  </label>
                  <input
                    id="inspector-op-id"
                    type="text"
                    value={devDocsOperationId}
                    onChange={(e) => setDevDocsOperationId(e.target.value)}
                    placeholder="listUsers"
                    className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--ink-primary)]"
                  />
                  <label htmlFor="inspector-api-method" className="text-2xs font-medium text-[var(--ink-muted)]">
                    API route
                  </label>
                  <div className="flex gap-1">
                    <select
                      id="inspector-api-method"
                      aria-label="HTTP method"
                      value={devDocsMethod}
                      onChange={(e) => setDevDocsMethod(e.target.value)}
                      className="w-[70px] px-1.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--ink-primary)]"
                    >
                      <option value="">—</option>
                      {['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                    <input
                      aria-label="API path"
                      type="text"
                      value={devDocsPath}
                      onChange={(e) => setDevDocsPath(e.target.value)}
                      placeholder="/v1/users"
                      className="flex-1 min-w-0 px-2 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--ink-primary)]"
                    />
                  </div>
                  <label htmlFor="inspector-api-version" className="text-2xs font-medium text-[var(--ink-muted)]">
                    API version
                  </label>
                  <input
                    id="inspector-api-version"
                    type="text"
                    value={devDocsVersion}
                    onChange={(e) => setDevDocsVersion(e.target.value)}
                    placeholder="v1"
                    className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--ink-primary)]"
                  />
                </>
              )}

              {developerMode && (
              <>
              <label htmlFor="inspector-sla" className="text-2xs font-medium text-[var(--ink-muted)]">
                SLA
              </label>
              <select
                id="inspector-sla"
                aria-label="Freshness review interval"
                value={reviewIntervalDays}
                onChange={(e) => setReviewIntervalDays(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium focus:outline-none focus:border-[var(--accent)] cursor-pointer"
              >
                <option value="">Default (60d)</option>
                <option value="30">30 days</option>
                <option value="60">60 days</option>
                <option value="90">90 days</option>
                <option value="180">180 days</option>
                <option value="365">365 days</option>
              </select>
              </>
              )}

              <label htmlFor="inspector-tags" className="text-2xs font-medium text-[var(--ink-muted)]">
                Tags
              </label>
              <div>
                <input
                  id="inspector-tags"
                  type="text"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="architecture, oauth"
                  aria-describedby="editor-tags-hint"
                  className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none focus:border-[var(--accent)]"
                />
                <span id="editor-tags-hint" className="sr-only">
                  Separate tags with commas.
                </span>
              </div>

              {developerMode && (
                <>
                  <label htmlFor="inspector-code-paths" className="text-2xs font-medium text-[var(--ink-muted)] self-start pt-1.5">
                    Tracked code
                  </label>
                  <div>
                    <textarea
                      id="inspector-code-paths"
                      rows={2}
                      value={codePathsText}
                      onChange={(e) => setCodePathsText(e.target.value)}
                      placeholder={'my-repo:src/auth/**\ndocs/**'}
                      className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] font-mono text-2xs focus:outline-none focus:border-[var(--accent)] resize-y"
                    />
                    <p className="mt-1 text-2xs text-[var(--ink-faint)]">
                      One glob per line so agents and PR checks know when this page may be stale.
                    </p>
                  </div>
                </>
              )}

              {developerMode && (
                <>
                  <label htmlFor="inspector-note" className="text-2xs font-medium text-[var(--ink-muted)]">
                    Note
                  </label>
                  <input
                    id="inspector-note"
                    type="text"
                    value={changeSummary}
                    onChange={(e) => setChangeSummary(e.target.value)}
                    placeholder="Optional commit note…"
                    className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none focus:border-[var(--accent)]"
                  />
                </>
              )}
            </div>

            {schema && (developerMode || usesTypedFields(ontology, pageType, { properties, relations, issues })) && (
              <div className="pt-2 border-t border-[var(--border-subtle)]">
                <TypedFields
                  compact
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
              </div>
            )}

            <div className="pt-3 border-t border-[var(--border-subtle)] text-2xs text-[var(--ink-muted)] space-y-1">
              <div>{MOD}S save · / blocks · [[ link page</div>
            </div>
          </aside>
        </DocumentPanel>
      </div>
      <ConfirmDialog
        open={discardConfirmOpen}
        title="Discard unsaved changes?"
        message={
          live.others.some((m) => m.state === 'editing')
            ? `Discard the draft for everyone? ${live.others
                .filter((m) => m.state === 'editing')
                .map((m) => m.name)
                .join(', ')} will go back to the saved page.`
            : 'Discard the unsaved changes and go back to the saved page?'
        }
        confirmLabel="Discard draft"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => void confirmDiscardLiveDraft()}
        onCancel={() => setDiscardConfirmOpen(false)}
      />
    </form>
  );
}
