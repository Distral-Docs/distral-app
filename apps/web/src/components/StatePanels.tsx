import { useEffect, useState, type ReactNode } from 'react';
import {
  FileQuestion,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Upload,
  WifiOff,
} from 'lucide-react';
import { BrandMark } from './BrandMark';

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
  'inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium rounded-[7px] transition cursor-pointer';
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
      <div className="w-10 h-10 rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-secondary)] flex items-center justify-center mb-4">
        {icon}
      </div>
      <h1
        id={headingId}
        tabIndex={-1}
        className="doc-headline text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)] focus:outline-none"
      >
        {title}
      </h1>
      <div className="mt-2 text-[14px] leading-relaxed text-[var(--ink-secondary)] max-w-[520px] space-y-2">
        {children}
      </div>
      {actions && <div className="mt-5 flex flex-wrap items-center gap-2">{actions}</div>}
    </section>
  );
}

/** Full-screen state when the first request to the server fails. */
export function ServerUnreachable({
  kind,
  onRetry,
}: {
  kind: 'offline' | 'failed';
  onRetry: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
      <div
        role="alert"
        className="w-full max-w-[420px] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-2xl p-7 sm:p-8 shadow-[var(--shadow-dialog)] space-y-4"
      >
        <BrandMark className="w-8 h-8" />
        <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {kind === 'offline' ? 'Can’t reach your Distral server' : 'Your Distral server returned an error'}
        </h1>
        <p className="text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
          {kind === 'offline'
            ? 'Check your connection, or check that the server is running. Your wiki is safe in its Git folder either way.'
            : 'The server is up but couldn’t answer. Its logs say why; restarting it usually clears this.'}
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
          <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
          {busy ? 'Trying again…' : 'Try again'}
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
    <code className="font-mono text-[12.5px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-primary)] break-all">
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

/** Reader state for a brand-new wiki with no pages. */
export function EmptyWikiPanel({
  onCreate,
  onImport,
  onConnect,
}: {
  onCreate: () => void;
  onImport: () => void;
  onConnect: () => void;
}) {
  const steps: Array<{ icon: ReactNode; title: string; body: string; action: ReactNode }> = [
    {
      icon: <KeyRound className="w-4 h-4" aria-hidden="true" />,
      title: 'Connect an AI client',
      body: 'Make a key for Claude Code, Cursor or any MCP client. Brainstorms you save there land here as pages.',
      action: (
        <button type="button" onClick={onConnect} className={primaryButton}>
          Make a key
        </button>
      ),
    },
    {
      icon: <Upload className="w-4 h-4" aria-hidden="true" />,
      title: 'Import what you already have',
      body: 'Bring in Markdown or HTML exports. Distral sorts them into spaces for you to review.',
      action: (
        <button type="button" onClick={onImport} className={secondaryButton}>
          Import documents
        </button>
      ),
    },
    {
      icon: <Plus className="w-4 h-4" aria-hidden="true" />,
      title: 'Write the first page',
      body: 'Start with a project overview. Agents will link new pages to it.',
      action: (
        <button type="button" onClick={onCreate} className={secondaryButton}>
          New page
        </button>
      ),
    },
  ];

  return (
    <section aria-labelledby="empty-heading" className="py-6">
      <h1
        id="empty-heading"
        tabIndex={-1}
        className="doc-headline text-[26px] font-semibold tracking-[-0.025em] text-[var(--ink-primary)] focus:outline-none"
      >
        Your wiki is empty
      </h1>
      <p className="mt-2 text-[14px] text-[var(--ink-secondary)] max-w-[520px]">
        Pages appear here as you and your AI tools write them. Pick one way to start.
      </p>
      <ol className="mt-6 space-y-3">
        {steps.map((step, idx) => (
          <li
            key={step.title}
            className="flex gap-4 p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]"
          >
            <span
              aria-hidden="true"
              className="w-7 h-7 shrink-0 rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-secondary)] flex items-center justify-center font-mono text-[11px] font-semibold"
            >
              {idx + 1}
            </span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[var(--ink-primary)]">
                {step.icon}
                {step.title}
              </div>
              <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">{step.body}</p>
              <div className="mt-3">{step.action}</div>
            </div>
          </li>
        ))}
      </ol>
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
      className={`mx-4 lg:mx-7 mt-3 px-3 py-2 rounded-lg border text-[12.5px] font-medium flex items-center justify-between gap-3 ${toneCls}`}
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
