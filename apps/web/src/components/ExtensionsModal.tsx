import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Plus, Puzzle, RefreshCw, X } from 'lucide-react';
import {
  api,
  ApiError,
  type ExtensionPermissionKey,
  type ExtensionsOverview,
  type InstalledExtension,
} from '../api';
import { copyText, useNativeDialog } from '../ui/platform';
import { ExtensionDeliveries } from './ExtensionDeliveries';
import { ExtensionDirectory } from './ExtensionDirectory';
import {
  CONTRIBUTION_LABELS,
  defaultGrant,
  formatWorkspaces,
  hasEventHandlers,
  isWritePermission,
  manifestIssueLines,
  parseManifestText,
  parseWorkspaces,
  summarizeContributions,
  toggleGrant,
} from '../ui/extension-logic';

const DOCS_URL = 'https://github.com/Distral-Docs/distral-app/blob/main/docs/extensions/README.md';

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  return err instanceof Error ? err.message : fallback;
}

interface Draft {
  permissions: ExtensionPermissionKey[];
  workspaces: string;
}

function draftFor(ext: InstalledExtension): Draft {
  return { permissions: defaultGrant(ext), workspaces: formatWorkspaces(ext.workspaces) };
}

function sameDraft(ext: InstalledExtension, draft: Draft): boolean {
  const a = [...ext.granted_permissions].sort().join(',');
  const b = [...draft.permissions].sort().join(',');
  return a === b && parseWorkspaces(draft.workspaces).join(',') === ext.workspaces.join(',');
}

export function ExtensionsModal({
  open,
  onClose,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [overview, setOverview] = useState<ExtensionsOverview | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [adding, setAdding] = useState(false);
  const [manifestText, setManifestText] = useState('');
  const [manifestIssues, setManifestIssues] = useState<string[]>([]);
  const [manifestUrl, setManifestUrl] = useState('');
  useNativeDialog(dialogRef, open, onClose);

  function apply(next: ExtensionsOverview) {
    setOverview(next);
    setDrafts(Object.fromEntries(next.extensions.map((e) => [e.id, draftFor(e)])));
  }

  async function refresh() {
    try {
      apply(await api.listExtensions());
      setError(null);
    } catch (err) {
      setOverview(null);
      setError(
        err instanceof ApiError && err.status === 403
          ? 'Only admins and owners can manage extensions.'
          : errorText(err, 'Could not load extensions.'),
      );
    }
  }

  useEffect(() => {
    if (open) {
      setSecret(null);
      refresh();
    }
  }, [open]);

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      setError(null);
      onNotify?.(done);
    } catch (err) {
      setError(errorText(err, 'That change was not saved.'));
    }
    await refresh();
  }

  async function enable(ext: InstalledExtension) {
    const draft = drafts[ext.id] ?? draftFor(ext);
    try {
      const res = await api.enableExtension(ext.id, {
        permissions: draft.permissions,
        workspaces: parseWorkspaces(draft.workspaces),
      });
      if (res.signing_secret) setSecret({ id: ext.id, value: res.signing_secret });
      setCopied(false);
      setError(null);
      onNotify?.(ext.enabled ? `${ext.name} updated` : `${ext.name} is on`);
    } catch (err) {
      setError(errorText(err, 'That change was not saved.'));
    }
    await refresh();
  }

  async function rotate(ext: InstalledExtension) {
    try {
      const res = await api.rotateExtensionSecret(ext.id);
      setSecret({ id: ext.id, value: res.signing_secret });
      setCopied(false);
      onNotify?.('New signing secret made');
    } catch (err) {
      setError(errorText(err, 'Could not make a new secret.'));
    }
  }

  async function addFromManifest() {
    const parsed = parseManifestText(manifestText);
    if (!parsed.ok) {
      setManifestIssues([parsed.message]);
      return;
    }
    try {
      const res = await api.installExtension(parsed.value);
      setManifestText('');
      setManifestIssues([]);
      setAdding(false);
      onNotify?.(`${res.extension.name} added. Turn it on when you're ready.`);
      await refresh();
    } catch (err) {
      const lines = err instanceof ApiError ? manifestIssueLines(err.details) : [];
      setManifestIssues(lines.length ? lines : [errorText(err, 'That manifest was not added.')]);
    }
  }

  async function addFromUrl() {
    const url = manifestUrl.trim();
    if (!url) {
      setManifestIssues(['Enter the address of its distral-extension.json.']);
      return;
    }
    try {
      const res = await api.addExtensionFromUrl(url);
      setManifestUrl('');
      setManifestIssues([]);
      setAdding(false);
      onNotify?.(`${res.extension.name} added. Turn it on when you're ready.`);
      await refresh();
    } catch (err) {
      const lines = err instanceof ApiError ? manifestIssueLines(err.details) : [];
      setManifestIssues(lines.length ? lines : [errorText(err, 'That extension was not added.')]);
    }
  }

  const permissionText = (key: ExtensionPermissionKey) =>
    overview?.permissions.find((p) => p.key === key)?.description ?? key;
  const extensions = overview?.extensions ?? [];

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="extensions-dialog-title"
      className="app-dialog w-[min(48rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-sm bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
            <Puzzle className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <h2 id="extensions-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
              Extensions
            </h2>
            <p className="text-2xs text-[var(--ink-muted)]">
              Extensions run outside this server and only get the permissions you grant
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close extensions dialog"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 max-h-[75dvh] overflow-y-auto app-scroll space-y-4 text-xs bg-[var(--bg-card)]">
        {error && (
          <div
            role="alert"
            className="rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-xs text-[var(--status-red)]"
          >
            {error}
          </div>
        )}

        {secret && (
          <div className="rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] p-3 space-y-2" role="status">
            <p className="font-medium text-[var(--ink-primary)]">
              Signing secret for {extensions.find((e) => e.id === secret.id)?.name ?? secret.id}
            </p>
            <p className="text-2xs text-[var(--ink-secondary)]">
              Give this to the extension's service so it can check that calls come from Distral. It's shown only
              now; make a new one if it's lost.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 select-all truncate px-2 py-1 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm font-mono">
                {secret.value}
              </code>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyText(secret.value);
                  setCopied(ok);
                  setError(ok ? null : 'Could not copy. Select the signing secret and copy it manually.');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm border border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
              >
                {copied ? <Check className="w-3 h-3" aria-hidden="true" /> : <Copy className="w-3 h-3" aria-hidden="true" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        )}

        {overview && overview.problems.length > 0 && (
          <div className="rounded-lg border border-[var(--status-amber-border)] bg-[var(--status-amber-bg)] p-3 space-y-1.5">
            <p className="flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--status-amber)]" aria-hidden="true" />
              {overview.problems.length === 1
                ? "1 file in the extensions folder wasn't loaded"
                : `${overview.problems.length} files in the extensions folder weren't loaded`}
            </p>
            <ul className="space-y-1 text-2xs text-[var(--ink-secondary)]">
              {overview.problems.map((p) => (
                <li key={p.file}>
                  <code className="font-mono">{p.file}</code>: {p.issues.map((i) => i.message).join('; ')}
                </li>
              ))}
            </ul>
          </div>
        )}

        {overview && extensions.length === 0 && (
          <div className="rounded-lg border border-dashed border-[var(--border-default)] p-6 text-center space-y-1.5">
            <p className="font-medium text-sm text-[var(--ink-primary)]">No extensions yet</p>
            <p className="text-[var(--ink-muted)]">
              Add one below from its address or manifest, pick one under Browse, or put its <code>distral-extension.json</code> in{' '}
              <code className="font-mono">{overview.extensions_dir}</code>.
            </p>
          </div>
        )}

        {extensions.length > 0 && (
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
            {extensions.map((ext) => {
              const draft = drafts[ext.id] ?? draftFor(ext);
              const changed = !sameDraft(ext, draft);
              return (
                <section key={ext.id} aria-labelledby={`ext-${ext.id}`} className="px-4 py-3.5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 id={`ext-${ext.id}`} className="font-medium text-sm text-[var(--ink-primary)]">
                        {ext.name}{' '}
                        <span className="font-normal text-[var(--ink-muted)]">
                          {ext.version} · {ext.publisher.name}
                        </span>
                      </h3>
                      <p className="text-[var(--ink-secondary)]">{ext.description}</p>
                      <p className="mt-0.5 text-2xs text-[var(--ink-muted)]">
                        <code className="font-mono">{ext.id}</code>
                        {' · '}
                        {ext.source === 'directory' ? `From the extensions folder (${ext.source_path})` : 'Added here'}
                        {ext.runtime_host ? ` · Calls ${ext.runtime_host}` : ' · Nothing runs outside Distral'}
                        {ext.homepage && (
                          <>
                            {' · '}
                            <a
                              href={ext.homepage}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-0.5 underline"
                            >
                              Homepage <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                            </a>
                          </>
                        )}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 px-2 py-0.5 rounded-full text-2xs font-medium ${
                        ext.enabled
                          ? 'bg-[var(--status-green-bg)] text-[var(--status-green)]'
                          : 'bg-[var(--bg-hover)] text-[var(--ink-muted)]'
                      }`}
                    >
                      {ext.enabled ? 'On' : 'Off'}
                    </span>
                  </div>

                  <div>
                    <p className="text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                      Adds {summarizeContributions(ext.contributions)}
                    </p>
                    <ul className="flex flex-wrap gap-1.5">
                      {ext.contributions.map((c) => (
                        <li
                          key={`${c.kind}:${c.name}`}
                          title={
                            c.missing_permissions.length
                              ? `Needs ${c.missing_permissions.join(', ')}`
                              : c.listed_as
                                ? `Assistants see it as ${c.listed_as}`
                                : undefined
                          }
                          className={`px-2 py-0.5 rounded-sm border text-2xs ${
                            c.active
                              ? 'border-[var(--border-default)] text-[var(--ink-primary)]'
                              : 'border-[var(--border-subtle)] text-[var(--ink-muted)]'
                          }`}
                        >
                          <span className="text-[var(--ink-muted)]">{CONTRIBUTION_LABELS[c.kind][0]}:</span> {c.title}
                          {c.missing_permissions.length > 0 && ext.enabled && ' (needs a permission)'}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {ext.requested_permissions.length > 0 && (
                    <fieldset className="space-y-1">
                      <legend className="text-2xs font-medium text-[var(--ink-secondary)] mb-1">Permissions it asks for</legend>
                      {ext.requested_permissions.map((key) => (
                        <label key={key} className="flex items-start gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={draft.permissions.includes(key)}
                            onChange={(e) =>
                              setDrafts((d) => ({
                                ...d,
                                [ext.id]: { ...draft, permissions: toggleGrant(draft.permissions, key, e.target.checked) },
                              }))
                            }
                          />
                          <span>
                            <code className="font-mono text-[var(--ink-primary)]">{key}</code>{' '}
                            <span className="text-[var(--ink-secondary)]">{permissionText(key)}</span>
                            {isWritePermission(key) && (
                              <span className="ml-1 text-[var(--status-amber)]">Changes pages</span>
                            )}
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor={`ext-ws-${ext.id}`} className="text-2xs text-[var(--ink-secondary)]">
                      Workspaces
                    </label>
                    <input
                      id={`ext-ws-${ext.id}`}
                      type="text"
                      value={draft.workspaces}
                      onChange={(e) => setDrafts((d) => ({ ...d, [ext.id]: { ...draft, workspaces: e.target.value } }))}
                      placeholder="All workspaces"
                      className="flex-1 min-w-[12rem] px-2 py-1 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm font-mono"
                    />
                  </div>

                  {hasEventHandlers(ext) && <ExtensionDeliveries extensionId={ext.id} onError={setError} />}

                  <div className="flex flex-wrap items-center gap-2">
                    {(!ext.enabled || changed) && (
                      <button
                        type="button"
                        onClick={() => enable(ext)}
                        className="px-3 py-1 rounded-sm bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium cursor-pointer"
                      >
                        {ext.enabled ? 'Save' : 'Turn on'}
                      </button>
                    )}
                    {ext.enabled && (
                      <button
                        type="button"
                        onClick={() => run(() => api.disableExtension(ext.id), `${ext.name} is off`)}
                        className="px-3 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                      >
                        Turn off
                      </button>
                    )}
                    {ext.has_signing_secret && (
                      <button
                        type="button"
                        onClick={() => rotate(ext)}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" aria-hidden="true" />
                        New signing secret
                      </button>
                    )}
                    {ext.source === 'admin' && (
                      <button
                        type="button"
                        onClick={() => run(() => api.removeExtension(ext.id), `${ext.name} removed`)}
                        className="ml-auto px-3 py-1 rounded-sm text-[var(--status-red)] hover:bg-[var(--status-red-bg)] cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {overview && (
          <div className="rounded-lg border border-[var(--border-subtle)] p-4 space-y-2">
            {!adding ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium rounded-sm cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add an extension
                </button>
                <button
                  type="button"
                  onClick={() => run(() => api.reloadExtensions().then(apply), 'Extensions folder read again')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Read the folder again
                </button>
                <a
                  href={DOCS_URL}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="ml-auto inline-flex items-center gap-1 text-[var(--ink-secondary)] underline"
                >
                  How to build one <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </div>
            ) : (
              <>
                <label htmlFor="extension-manifest-url" className="block text-2xs font-medium text-[var(--ink-secondary)]">
                  Its address
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="extension-manifest-url"
                    type="url"
                    value={manifestUrl}
                    onChange={(e) => setManifestUrl(e.target.value)}
                    placeholder="https://ext.example.com/distral-extension.json"
                    spellCheck={false}
                    className="flex-1 min-w-0 px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm font-mono text-2xs focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={addFromUrl}
                    className="px-3 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium rounded-sm cursor-pointer"
                  >
                    Add from address
                  </button>
                </div>
                <label htmlFor="extension-manifest" className="block pt-1 text-2xs font-medium text-[var(--ink-secondary)]">
                  Or paste its distral-extension.json
                </label>
                <textarea
                  id="extension-manifest"
                  value={manifestText}
                  onChange={(e) => setManifestText(e.target.value)}
                  rows={8}
                  spellCheck={false}
                  placeholder='{ "api_version": "distral.extension/v1", "id": "acme.example", ... }'
                  className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm font-mono text-2xs focus:border-[var(--accent)] focus:outline-none"
                />
                {manifestIssues.length > 0 && (
                  <ul role="alert" className="space-y-0.5 text-2xs text-[var(--status-red)]">
                    {manifestIssues.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={addFromManifest}
                    className="px-3 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium rounded-sm cursor-pointer"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAdding(false);
                      setManifestIssues([]);
                    }}
                    className="px-3 py-1.5 rounded-sm text-[var(--ink-secondary)] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <span className="text-2xs text-[var(--ink-muted)]">It's added switched off.</span>
                </div>
              </>
            )}
          </div>
        )}

        {overview && (
          <ExtensionDirectory
            permissionText={permissionText}
            onAdded={async (name) => {
              onNotify?.(`${name} added. Turn it on when you're ready.`);
              await refresh();
            }}
            onError={(message) => setError(message)}
          />
        )}
      </div>
    </dialog>
  );
}
