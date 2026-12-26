import { useEffect, useState, type ReactNode } from 'react';
import {
  FileQuestion,
  FileText,
  KeyRound,
  Layers,
  ListChecks,
  Plus,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  Sparkles,
  Upload,
  WifiOff,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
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
      <div className="w-10 h-10 rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-secondary)] flex items-center justify-center mb-4">
        {icon}
      </div>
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

/** Full-screen state when the first request to the server fails or a Cloud workspace is waking. */
export function ServerUnreachable({
  kind,
  retryAfterSeconds = 3,
  cloudWorkspace = false,
  onRetry,
}: {
  kind: 'offline' | 'failed' | 'waking';
  retryAfterSeconds?: number;
  cloudWorkspace?: boolean;
  onRetry: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const waking = kind === 'waking';

  useEffect(() => {
    if (!waking) return;
    const delayMs = Math.max(2, Math.min(retryAfterSeconds, 15)) * 1000;
    const timer = window.setTimeout(() => {
      void onRetry();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [waking, retryAfterSeconds, onRetry]);

  const title = waking
    ? 'Waking your workspace…'
    : kind === 'offline'
      ? 'Can’t reach your Distral server'
      : cloudWorkspace
        ? 'Your workspace isn’t ready yet'
        : 'Your Distral server returned an error';

  const body = waking
    ? 'Your workspace was paused while idle and is starting back up. This page checks automatically every few seconds.'
    : kind === 'offline'
      ? 'Check your connection, or check that the server is running. Your wiki is safe in its Git folder either way.'
      : cloudWorkspace
        ? 'It didn’t answer right away — it may still be starting or updating. Try again in a moment.'
        : 'The server is up but couldn’t answer. Its logs say why; restarting it usually clears this.';

  return (
    <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
      <div
        role={waking ? 'status' : 'alert'}
        className="w-full max-w-[420px] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg p-7 sm:p-8 shadow-[var(--shadow-dialog)] space-y-4"
      >
        <BrandMark className="w-8 h-8" />
        <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {title}
        </h1>
        <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
          {body}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onRetry();
            } finally {
              setBusy(false);
            }
          }}
          className={`${primaryButton} disabled:opacity-60`}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy || waking ? 'animate-spin' : ''}`} aria-hidden="true" />
          {waking ? (busy ? 'Checking…' : 'Check now') : busy ? 'Trying again…' : 'Try again'}
        </button>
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

/** Reader state for a brand-new wiki with no pages — value-first templates before setup. */
export function EmptyWikiPanel({
  onCreate,
  onCreateWithTemplate,
  onLoadSample,
  onImport,
  onConnect,
}: {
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

  const templateIcons: Record<string, ReactNode> = {
    overview: <Layers className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />,
    decision: <Scale className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />,
    runbook: <ListChecks className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />,
    notes: <FileText className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />,
  };

  const featuredTemplates = PAGE_TEMPLATES.slice(0, 3);

  return (
    <section aria-labelledby="empty-heading" className="py-6 space-y-7">
      <div>
        <h1
          id="empty-heading"
          tabIndex={-1}
          className="doc-headline text-2xl font-semibold tracking-[-0.03em] text-[var(--ink-primary)] focus:outline-none"
        >
          Start your workspace
        </h1>
        <p className="mt-2 text-sm text-[var(--ink-secondary)] max-w-[540px] leading-relaxed">
          Create your first page from a starter template, explore a 3-page sample space, or bring in docs you already have.
        </p>
      </div>

      {/* Primary row: 1-click starter templates */}
      <div className="space-y-2.5">
        <div className="text-2xs font-semibold uppercase tracking-[0.07em] text-[var(--ink-muted)]">
          Quick-start templates
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {featuredTemplates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => startTemplate(tpl.id)}
              className="group text-left p-4 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--accent)] bg-[var(--bg-card)] shadow-[var(--shadow-xs)] transition cursor-pointer"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent)] transition-colors">
                {templateIcons[tpl.id]}
                <span>{tpl.label}</span>
              </div>
              <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">{tpl.description}</p>
            </button>
          ))}
          <button
            type="button"
            onClick={() => startTemplate(undefined)}
            className="group text-left p-4 rounded-lg border border-dashed border-[var(--border-default)] hover:border-[var(--accent)] bg-[var(--bg-subtle)]/45 hover:bg-[var(--bg-card)] transition cursor-pointer"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent)] transition-colors">
              <Plus className="w-4 h-4 text-[var(--ink-muted)] group-hover:text-[var(--accent)]" aria-hidden="true" />
              <span>Blank page</span>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
              Open a clean writing canvas and structure it yourself.
            </p>
          </button>
        </div>
      </div>

      {/* Secondary row: sample space, import, connect AI */}
      <div className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
        <div className="text-2xs font-semibold uppercase tracking-[0.07em] text-[var(--ink-muted)]">
          Other ways to get started
        </div>
        <ol className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {onLoadSample && (
            <li className="flex flex-col justify-between p-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--ink-primary)]">
                  <Sparkles className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
                  <span>Try sample docs</span>
                </div>
                <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                  Load 3 linked pages to explore reading, linking, and the graph right away.
                </p>
              </div>
              <div className="mt-3">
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
                  className={`${secondaryButton} w-full justify-center disabled:opacity-60`}
                >
                  {loadingSample ? 'Loading samples…' : 'Load sample space'}
                </button>
              </div>
            </li>
          )}
          <li className="flex flex-col justify-between p-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--ink-primary)]">
                <Upload className="w-4 h-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                <span>Import docs</span>
              </div>
              <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                Drop Markdown, HTML, or exports from another wiki tool.
              </p>
            </div>
            <div className="mt-3">
              <button type="button" onClick={onImport} className={`${secondaryButton} w-full justify-center`}>
                Import documents
              </button>
            </div>
          </li>
          <li className="flex flex-col justify-between p-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--ink-primary)]">
                <KeyRound className="w-4 h-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                <span>Connect AI</span>
              </div>
              <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                Link Claude, ChatGPT, or coding agents once your first pages are ready.
              </p>
            </div>
            <div className="mt-3">
              <button type="button" onClick={onConnect} className={`${secondaryButton} w-full justify-center`}>
                Connect assistant
              </button>
            </div>
          </li>
        </ol>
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
