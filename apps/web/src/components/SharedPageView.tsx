import { useEffect, useMemo, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { api, ApiError, type SharedPageResponse } from '../api';
import { useTheme } from '../ui/platform';
import { unlinkWikilinks } from '../ui/share-route';
import { BrandMark } from './BrandMark';
import { MarkdownRenderer } from './MarkdownRenderer';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; page: SharedPageResponse }
  | { kind: 'unavailable' }
  | { kind: 'failed' };

/**
 * What someone sees when they open a share link: one page, read only. There is no sidebar,
 * search or sign-in, and links to other pages show as plain text, because the link opens
 * this page and nothing else.
 */
export function SharedPageView({ token }: { token: string }) {
  const { theme, toggleTheme } = useTheme();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    let alive = true;
    api
      .readSharedPage(token)
      .then((page) => {
        if (!alive) return;
        setState({ kind: 'ready', page });
        document.title = `${page.title} · Distral Docs`;
      })
      .catch((err) => {
        if (!alive) return;
        setState(err instanceof ApiError && err.status === 404 ? { kind: 'unavailable' } : { kind: 'failed' });
      });
    return () => {
      alive = false;
    };
  }, [token]);

  const markdown = useMemo(
    () => (state.kind === 'ready' ? unlinkWikilinks(state.page.content_markdown) : ''),
    [state],
  );

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <header className="h-[52px] border-b border-[var(--border-subtle)] px-4 sm:px-7 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0 text-sm text-[var(--ink-muted)]">
          <BrandMark className="w-5 h-5 shrink-0" />
          <span className="truncate">Shared from Distral Docs · read only</span>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
        </button>
      </header>

      <main className="max-w-[880px] mx-auto px-6 sm:px-10 lg:px-12 pt-10 pb-24">
        {state.kind === 'loading' && (
          <p role="status" className="text-sm text-[var(--ink-muted)]">
            Loading the shared page…
          </p>
        )}
        {state.kind === 'unavailable' && (
          <div role="alert" className="space-y-2">
            <h1 className="text-xl font-semibold">This link isn’t available</h1>
            <p className="text-sm text-[var(--ink-secondary)]">
              It may have been turned off or have expired. Ask the person who shared it for a new link.
            </p>
          </div>
        )}
        {state.kind === 'failed' && (
          <div role="alert" className="space-y-2">
            <h1 className="text-xl font-semibold">The page didn’t load</h1>
            <p className="text-sm text-[var(--ink-secondary)]">Check your connection and reload to try again.</p>
          </div>
        )}
        {state.kind === 'ready' && (
          <article aria-labelledby="shared-title">
            <h1
              id="shared-title"
              className="doc-headline text-display font-semibold tracking-[-0.03em] leading-[1.18] text-[var(--ink-primary)]"
            >
              {state.page.title}
            </h1>
            <p className="mt-3 text-xs text-[var(--ink-muted)]">
              Last updated {new Date(state.page.updated_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}
            </p>
            <div className="mt-8">
              <MarkdownRenderer markdown={markdown} pageTitle={state.page.title} theme={theme} />
            </div>
          </article>
        )}
      </main>
    </div>
  );
}
