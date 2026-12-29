import { useEffect, useState, type ReactNode } from 'react';
import { FileQuestion, Plus, RefreshCw, Search, ShieldAlert, WifiOff } from 'lucide-react';
import { BrandKnotWaiting, BrandMark } from './BrandMark';
import type { BootErrorState } from '../ui/boot-error';
import { PAGE_TEMPLATES } from '../ui/page-templates';

export type ProblemKind = 'not_found' | 'forbidden' | 'offline' | 'failed' | 'bad_url';

export interface PageProblem {
  kind: ProblemKind;
  /** The page path that failed, or the address that matched no view. */
  target: string;
}

/** Tracks the browser's online state, for the offline banner. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

const buttonBase =
  'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm transition cursor-pointer';
const primaryButton = `${buttonBase} bg-[var(--ink-primary)] text-[var(--bg-canvas)] hover:opacity-90`;
const secondaryButton = `${buttonBase} text-[var(--ink-primary)] bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-subtle)]`;

function Panel({
  icon,
  title,
  children,
  actions,
  headingId,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  headingId?: string;
}) {
  return (
    <section aria-labelledby={headingId} className="py-6">
      <div className="text-[var(--ink-muted)] mb-4">{icon}</div>
      <h1
        id={headingId}
        tabIndex={-1}
        className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)] focus:outline-none"
      >
        {title}
      </h1>
      <div className="mt-2 text-base leading-relaxed text-[var(--ink-secondary)] max-w-[520px] space-y-2">
        {children}
      </div>
      {actions && <div className="mt-5 flex flex-wrap items-center gap-2">{actions}</div>}
    </section>
  );
}

/**
 * Full-screen state when the first request to the server fails, a Cloud workspace is waking, or this
 * account can't open it. The Cloud words match Distral Cloud's own pages (distral-cloud,
 * apps/control-plane/src/wait-page.ts and router.ts).
 */
export function ServerUnreachable({
  kind,
  retryAfterSeconds = 3,
  cloudWorkspace = false,
  onRetry,
}: {
  kind: BootErrorState['kind'];
  retryAfterSeconds?: number;
  cloudWorkspace?: boolean;
  onRetry: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const waking = kind === 'waking';
  const noAccess = kind === 'no_access';

  useEffect(() => {
    if (!waking) return;
    const delayMs = Math.max(2, Math.min(retryAfterSeconds, 15)) * 1000;
    const timer = window.setTimeout(() => {
      void onRetry();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [waking, retryAfterSeconds, onRetry]);

  const retry = async () => {
    setBusy(true);
    try {
      await onRetry();
    } finally {
      setBusy(false);
    }
  };

  if (waking) {
    return (
      <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
        <div className="auth-card w-full max-w-[420px] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg p-7 sm:p-8 shadow-[var(--shadow-dialog)] text-center">
          <BrandKnotWaiting className="w-24 h-24 mx-auto mt-1.5 mb-6" />
          <div role="status">
            <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              Opening your workspace
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-balance text-[var(--ink-muted)]">
              Your docs will open here as soon as it’s ready.
            </p>
          </div>
          <p className="shown-later mt-5 text-xs text-[var(--ink-muted)]">
            Still waiting?{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() => void retry()}
              className="text-[var(--accent)] underline underline-offset-2 cursor-pointer"
            >
              Try again
            </button>
            , or email support@distral.app.
          </p>
        </div>
      </div>
    );
  }

  const title =
    kind === 'offline'
      ? 'Can’t reach your Distral server'
      : noAccess
        ? 'Workspace not found'
        : cloudWorkspace
          ? 'We couldn’t open this workspace'
          : 'Your Distral server returned an error';

  const body =
    kind === 'offline'
      ? 'Check your connection, or check that the server is running. Your wiki is safe in its Git folder either way.'
      : noAccess
        ? 'There is no workspace at this address, or you don’t have access to it.'
        : cloudWorkspace
          ? 'Try again in a minute. If it still doesn’t open, email support@distral.app.'
          : 'The server is up but couldn’t answer. Its logs say why; restarting it usually clears this.';

  return (
    <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
      <div
        role="alert"
        className="auth-card w-full max-w-[420px] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg p-7 sm:p-8 shadow-[var(--shadow-dialog)] space-y-4"
      >
        <BrandMark className="w-8 h-8" />
        <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {title}
        </h1>
        <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
          {body}
        </p>
        {noAccess ? (
          <a href="/" className={primaryButton}>
            Your workspaces
          </a>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void retry()}
            className={`${primaryButton} disabled:opacity-60`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
            {busy ? 'Trying again…' : 'Try again'}
          </button>
        )}
      </div>
    </div>
  );
}

/** Reader state when a page can't be shown. */
export function PageProblemPanel({
  problem,
  onRetry,
  onSearch,
  onCreateHere,
  onGoHome,
}: {
  problem: PageProblem;
  onRetry: () => void;
  onSearch: () => void;
  onCreateHere?: () => void;
  onGoHome: () => void;
}) {
  const code = (
    <code className="font-mono text-xs px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-primary)] break-all">
      {problem.target}
    </code>
  );
  const home = (
    <button type="button" onClick={onGoHome} className={secondaryButton}>
      Go to the home page
    </button>
  );
  const search = (
    <button type="button" onClick={onSearch} className={secondaryButton}>
      <Search className="w-3.5 h-3.5" aria-hidden="true" />
      Search the wiki
    </button>
  );

  switch (problem.kind) {
    case 'not_found':
      return (
        <Panel
          headingId="problem-heading"
          icon={<FileQuestion className="w-5 h-5" aria-hidden="true" />}
          title="This page isn’t in the wiki"
          actions={
            <>
              {onCreateHere && (
                <button type="button" onClick={onCreateHere} className={primaryButton}>
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Create a page here
                </button>
              )}
              {search}
              {home}
            </>
          }
        >
          <p>Nothing is stored at {code}. It may have been renamed, merged into another page, or never written.</p>
        </Panel>
      );
    case 'bad_url':
      return (
        <Panel
          headingId="problem-heading"
          icon={<FileQuestion className="w-5 h-5" aria-hidden="true" />}
          title="Nothing lives at this address"
          actions={
            <>
              {search}
              {home}
            </>
          }
        >
          <p>Distral has no view at {code}. Page addresses start with /p/.</p>
        </Panel>
      );
    case 'forbidden':
      return (
        <Panel
          headingId="problem-heading"
          icon={<ShieldAlert className="w-5 h-5" aria-hidden="true" />}
          title="You don’t have access to this page"
          actions={home}
        >
          <p>{code} is in a workspace your account can’t read. An admin can add the workspace to your account.</p>
        </Panel>
      );
    case 'offline':
      return (
        <Panel
          headingId="problem-heading"
          icon={<WifiOff className="w-5 h-5" aria-hidden="true" />}
          title="Can’t reach the server"
          actions={
            <button type="button" onClick={onRetry} className={primaryButton}>
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Try again
            </button>
          }
        >
          <p>{code} didn’t load because the connection dropped. It will load once you’re back online.</p>
        </Panel>
      );
    case 'failed':
      return (
        <Panel
          headingId="problem-heading"
          icon={<ShieldAlert className="w-5 h-5" aria-hidden="true" />}
          title="This page didn’t load"
          actions={
            <>
              <button type="button" onClick={onRetry} className={primaryButton}>
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                Try again
              </button>
              {home}
            </>
          }
        >
          <p>The server returned an error for {code}. Its logs say why.</p>
        </Panel>
      );
  }
}

const startRow =
  'w-full px-3 -mx-3 box-content py-3.5 flex flex-col sm:flex-row sm:items-baseline gap-x-6 gap-y-0.5 text-left rounded-sm hover:bg-[var(--bg-hover)] transition-colors cursor-pointer';

function StartOption({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <div className="min-w-0">
        <div className="text-sm font-medium text-[var(--ink-primary)]">{title}</div>
        <p className="text-sm text-[var(--ink-muted)]">{detail}</p>
      </div>
      {children}
    </li>
  );
}

/** Reader state for a brand-new wiki with no pages — value-first templates before setup. */
export function EmptyWikiPanel({
  onCreate,
  onCreateWithTemplate,
  onLoadSample,
  onImport,
  onConnect,
  readOnly = false,
}: {
  /** People who can only read have nothing to start here yet. */
  readOnly?: boolean;
  onCreate?: () => void;
  onCreateWithTemplate?: (templateId?: string) => void;
  onLoadSample?: () => Promise<void>;
  onImport: () => void;
  onConnect: () => void;
}) {
  const [loadingSample, setLoadingSample] = useState(false);
  const startTemplate = (templateId?: string) => {
    if (onCreateWithTemplate) onCreateWithTemplate(templateId);
    else onCreate?.();
  };

  const featuredTemplates = PAGE_TEMPLATES.slice(0, 3);

  if (readOnly) {
    return (
      <section aria-labelledby="empty-heading" className="py-6">
        <h1
          id="empty-heading"
          tabIndex={-1}
          className="doc-headline text-xl font-semibold tracking-[-0.025em] text-[var(--ink-primary)] focus:outline-none"
        >
          Nothing to read yet
        </h1>
        <p className="mt-2 text-sm text-[var(--ink-secondary)] max-w-[540px] leading-relaxed">
          Pages show up here once someone with write access adds them. Your access is read-only.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="empty-heading" className="py-6 space-y-7">
      <div>
        <h1
          id="empty-heading"
          tabIndex={-1}
          className="doc-headline text-xl font-semibold tracking-[-0.025em] text-[var(--ink-primary)] focus:outline-none"
        >
          Start your workspace
        </h1>
        <p className="mt-2 text-sm text-[var(--ink-secondary)] max-w-[540px] leading-relaxed">
          Pick a starting point for your first page. You can change everything later.
        </p>
      </div>

      <ul className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
        {featuredTemplates.map((tpl) => (
          <li key={tpl.id}>
            <button type="button" onClick={() => startTemplate(tpl.id)} className={startRow}>
              <span className="text-sm font-medium text-[var(--ink-primary)] sm:w-52 shrink-0">{tpl.label}</span>
              <span className="text-sm text-[var(--ink-muted)]">{tpl.description}</span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" onClick={() => startTemplate(undefined)} className={startRow}>
            <span className="text-sm font-medium text-[var(--ink-primary)] sm:w-52 shrink-0">Blank page</span>
            <span className="text-sm text-[var(--ink-muted)]">Start writing and structure it yourself.</span>
          </button>
        </li>
      </ul>

      <div>
        <h2 className="text-base font-semibold text-[var(--ink-primary)]">Or bring something in</h2>
        <ul className="mt-3 space-y-5">
          {onLoadSample && (
            <StartOption title="Try sample docs" detail="Adds three linked pages, so you can try reading, linking, and the graph.">
              <button
                type="button"
                disabled={loadingSample}
                onClick={async () => {
                  setLoadingSample(true);
                  try {
                    await onLoadSample();
                  } finally {
                    setLoadingSample(false);
                  }
                }}
                className={`${secondaryButton} disabled:opacity-60`}
              >
                {loadingSample ? 'Loading samples…' : 'Load sample space'}
              </button>
            </StartOption>
          )}
          <StartOption title="Import docs" detail="Markdown, HTML, or an export from another wiki.">
            <button type="button" onClick={onImport} className={secondaryButton}>
              Import documents
            </button>
          </StartOption>
          <StartOption title="Connect AI" detail="Let Claude, ChatGPT, or a coding agent read and write these pages.">
            <button type="button" onClick={onConnect} className={secondaryButton}>
              Connect assistant
            </button>
          </StartOption>
        </ul>
      </div>
    </section>
  );
}

/** Thin banner above the reader for connection and list-loading problems. */
export function InlineBanner({
  tone,
  children,
  onRetry,
}: {
  tone: 'amber' | 'red';
  children: ReactNode;
  onRetry?: () => void;
}) {
  const toneCls =
    tone === 'red'
      ? 'bg-[var(--status-red-bg)] border-[var(--status-red-border)] text-[var(--status-red)]'
      : 'bg-[var(--status-amber-bg)] border-[var(--status-amber-border)] text-[var(--status-amber)]';
  return (
    <div
      role={tone === 'red' ? 'alert' : 'status'}
      className={`mx-4 lg:mx-7 mt-3 px-3 py-2 rounded-sm border text-xs font-medium flex items-center justify-between gap-3 ${toneCls}`}
    >
      <span className="flex items-center gap-2 min-w-0">
        {tone === 'amber' ? (
          <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{children}</span>
      </span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="underline underline-offset-2 cursor-pointer shrink-0">
          Try again
        </button>
      )}
    </div>
  );
}
