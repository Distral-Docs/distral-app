import { useCallback, useEffect, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { PageTreeNode } from '../api';

export type ThemeMode = 'light' | 'dark';

/** Missing clipboard access (for example on HTTP) and rejected writes are both failures. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function readInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme;
    if (attr === 'dark' || attr === 'light') return attr;
  }
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('distral-theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // ignore storage errors
    }
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  }
  return 'light';
}

export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#111112' : '#F4F4F5');
    }
    try {
      localStorage.setItem('distral-theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (location.protocol === 'https:' && ['cloud.distral.app', 'demo.distral.app'].includes(location.hostname)) {
      document.cookie = `distral_theme=${next}; Domain=distral.app; Path=/; Secure; SameSite=Lax; Max-Age=31536000`;
    }
  }, [theme]);

  return { theme, setTheme, toggleTheme };
}

export type DocWidthMode = 'comfortable' | 'wide';

export const DOC_WIDTH_STORAGE_KEY = 'distral-doc-width';

export function readInitialDocWidth(): DocWidthMode {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(DOC_WIDTH_STORAGE_KEY);
      if (saved === 'wide' || saved === 'comfortable') return saved;
    } catch {
      // ignore storage errors
    }
  }
  return 'comfortable';
}

export function saveDocWidth(mode: DocWidthMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DOC_WIDTH_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function useDocWidth() {
  const [docWidth, setDocWidth] = useState<DocWidthMode>(readInitialDocWidth);

  useEffect(() => {
    saveDocWidth(docWidth);
  }, [docWidth]);

  const toggleDocWidth = useCallback(() => {
    setDocWidth((prev) => (prev === 'wide' ? 'comfortable' : 'wide'));
  }, []);

  return { docWidth, setDocWidth, toggleDocWidth };
}

let supportsDisplayTransitionCache: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransitionCache;
}

function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

export async function closeDialogSmoothly(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 250)),
      ]);
    }
    dialog.removeAttribute('data-closing');
  }
  if (dialog.open) {
    dialog.close();
  }
}

/**
 * Wires a native <dialog> element with showModal(), closedby="any" light-dismiss
 * (including Safari fallback), and animated top-layer close handling.
 */
export function useNativeDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
): void {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.removeAttribute('data-closing');
      dialog.showModal();
    } else if (!open && dialog.open) {
      void closeDialogSmoothly(dialog);
    }
  }, [dialogRef, open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogSmoothly(dialog).then(onClose);
    };

    const handleClick = (event: MouseEvent) => {
      if ('closedBy' in HTMLDialogElement.prototype) return;
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        void closeDialogSmoothly(dialog).then(onClose);
      }
    };

    const handleClose = () => {
      onClose();
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('click', handleClick);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('click', handleClick);
      dialog.removeEventListener('close', handleClose);
    };
  }, [dialogRef, onClose]);
}

export const reducedMotion = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/**
 * Wraps same-document state changes in document.startViewTransition() when available,
 * and routes keyboard focus to the new view heading for screen-reader continuity.
 */
export function runViewTransition(updateDom: () => void, focusElementId?: string, isCurrent = () => true): void {
  const focusTarget = () => {
    if (!focusElementId) return;
    let attempts = 0;
    const tryFocus = () => {
      if (!isCurrent() || document.querySelector('dialog[open]')) return;
      const el = document.getElementById(focusElementId);
      if (el) {
        el.focus({ preventScroll: true });
        return;
      }
      // Lazy-loaded route chunks (<Suspense>) may finish mounting a few frames after setView().
      if (attempts < 120) {
        attempts += 1;
        requestAnimationFrame(tryFocus);
      }
    };
    requestAnimationFrame(tryFocus);
  };

  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> };
  };

  if (typeof doc.startViewTransition !== 'function' || reducedMotion()) {
    updateDom();
    focusTarget();
    return;
  }

  const transition = doc.startViewTransition(() => {
    // A second navigation can begin before the snapshot callback runs.
    if (isCurrent()) flushSync(updateDom);
  });
  // The browser skips the animation when it can't run (the window was resized, the tab is
  // hidden) and rejects these. The page has changed all the same, so that isn't an error.
  transition.ready.catch(() => undefined);
  transition.finished.catch(() => undefined).finally(focusTarget);
}

/**
 * Converts canonical paths like `wiki/distral/architecture.md` into clean display names.
 */
export function formatSpaceName(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

/** How this device writes a shortcut: ⌘K on Apple devices, Ctrl+K elsewhere. */
export function shortcutLabel(key: string, apple: boolean = IS_APPLE): string {
  return apple ? `⌘${key}` : `Ctrl+${key}`;
}

/** A readable title for a page that doesn't exist yet, from its address: `refund-policy` is "Refund policy". */
export function titleFromPath(pagePath: string): string {
  const name = formatPageSlug(pagePath).replace(/[-_]+/g, ' ').trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function formatPageSlug(pagePath: string): string {
  const file = pagePath.split('/').pop() ?? pagePath;
  return file.replace(/\.md$/i, '');
}

export interface FlatPageItem {
  path: string;
  title: string;
  workspace: string;
  status?: string;
  page_type?: string;
}

export function flattenTreeFiles(nodes: PageTreeNode[]): FlatPageItem[] {
  const out: FlatPageItem[] = [];
  const walk = (list: PageTreeNode[], currentWorkspace: string) => {
    for (const node of list) {
      if (node.type === 'dir') {
        if (node.children) {
          walk(node.children, node.workspace || node.name);
        }
      } else {
        out.push({
          path: node.path,
          title: node.title || formatSpaceName(formatPageSlug(node.path)),
          workspace: node.workspace || currentWorkspace,
          status: node.status,
          page_type: node.page_type,
        });
        // A page with pages under it (see page-tree.ts) comes before them.
        if (node.children) walk(node.children, currentWorkspace);
      }
    }
  };
  walk(nodes, 'default');
  return out;
}

export function estimateReadingMinutes(markdown: string): number {
  const words = markdown.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 210));
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
