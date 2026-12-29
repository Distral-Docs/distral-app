import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  type ExtensionPermissionKey,
  type ExtensionsOverview,
  type InstalledExtension,
} from '../api';
import { copyText, useNativeDialog } from '../ui/platform';
import { ExtensionBrandBadge } from './BrandIcons';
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
  toggleGrant,
} from '../ui/extension-logic';

const DOCS_URL = 'https://github.com/Distral-Docs/distral-app/blob/main/docs/extensions/README.md';

type ExtTab = 'installed' | 'browse';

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
  const [tab, setTab] = useState<ExtTab>('installed');
  const [overview, setOverview] = useState<ExtensionsOverview | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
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
      setTab('installed');
      setSecret(null);
      setAdding(false);
      setExpanded({});
      void refresh();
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
      setTab('installed');
      setExpanded((e) => ({ ...e, [res.extension.id]: true }));
      onNotify?.(`${res.extension.name} added. Review permissions and turn it on.`);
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
      setTab('installed');
      setExpanded((e) => ({ ...e, [res.extension.id]: true }));
      onNotify?.(`${res.extension.name} added. Review permissions and turn it on.`);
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
      className="app-dialog w-[min(46rem,calc(100vw-2rem))] overflow-hidden"
    >
      {/* Header */}
      <div className="dialog-head flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="extensions-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)] truncate">
            Extensions
          </h2>
          <p className="text-2xs text-[var(--ink-muted)] truncate">
            Sandboxed add-ons that only get the permissions you grant
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close extensions dialog"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Tab bar + Add custom action */}
      {overview && (
        <div className="px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <div role="tablist" aria-label="Extension views" className="flex items-center gap-1">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'installed'}
              onClick={() => setTab('installed')}
              className={`px-3 py-2.5 text-xs font-medium border-b-2 transition cursor-pointer -mb-px ${
                tab === 'installed'
                  ? 'border-[var(--accent)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Installed ({extensions.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'browse'}
              onClick={() => setTab('browse')}
              className={`px-3 py-2.5 text-xs font-medium border-b-2 transition cursor-pointer -mb-px ${
                tab === 'browse'
                  ? 'border-[var(--accent)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Browse
            </button>
          </div>
          <div className="flex items-center gap-1.5 py-1.5">
            <button
              type="button"
              onClick={() => void run(() => api.reloadExtensions().then(apply), 'Extensions folder read again')}
              title="Reload extensions folder"
              aria-label="Reload extensions folder"
              className="p-1.5 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setAdding((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm btn-lit text-2xs font-medium cursor-pointer"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span>{adding ? 'Cancel' : 'Add custom'}</span>
            </button>
          </div>
        </div>
      )}

      <div className="p-5 max-h-[70dvh] overflow-y-auto app-scroll space-y-3.5 text-xs bg-[var(--bg-card)]">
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
              Give this to the extension&apos;s service to verify Distral requests. Shown once.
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

        {/* Inline add-custom drawer when toggled */}
        {overview && adding && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <label htmlFor="extension-manifest-url" className="text-2xs font-semibold text-[var(--ink-primary)]">
                Add from manifest URL
              </label>
              <a
                href={DOCS_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-2xs text-[var(--accent)] hover:underline"
              >
                Docs <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
              </a>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="extension-manifest-url"
                type="url"
                value={manifestUrl}
                onChange={(e) => setManifestUrl(e.target.value)}
                placeholder="https://ext.example.com/distral-extension.json"
                spellCheck={false}
                className="flex-1 min-w-0 px-2.5 py-1.5 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm font-mono text-2xs focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void addFromUrl()}
                className="px-3 py-1.5 btn-lit font-medium rounded-sm cursor-pointer shrink-0"
              >
                Add URL
              </button>
            </div>
            <details className="pt-1">
              <summary className="text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer select-none">
                Or paste distral-extension.json
              </summary>
              <div className="mt-2 space-y-2">
                <textarea
                  id="extension-manifest"
                  value={manifestText}
                  onChange={(e) => setManifestText(e.target.value)}
                  rows={6}
                  spellCheck={false}
                  placeholder='{ "api_version": "distral.extension/v1", "id": "acme.example", ... }'
                  className="w-full px-2.5 py-1.5 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm font-mono text-2xs focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void addFromManifest()}
                  className="px-3 py-1.5 btn-lit font-medium rounded-sm cursor-pointer"
                >
                  Add from JSON
                </button>
              </div>
            </details>
            {manifestIssues.length > 0 && (
              <ul role="alert" className="space-y-0.5 text-2xs text-[var(--status-red)]">
                {manifestIssues.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {overview && overview.problems.length > 0 && tab === 'installed' && (
          <div className="rounded-lg border border-[var(--status-amber-border)] bg-[var(--status-amber-bg)] p-3 space-y-1">
            <p className="flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--status-amber)]" aria-hidden="true" />
              {overview.problems.length === 1
                ? "1 file in the extensions folder wasn't loaded"
                : `${overview.problems.length} files in the extensions folder weren't loaded`}
            </p>
            <ul className="space-y-0.5 text-2xs text-[var(--ink-secondary)]">
              {overview.problems.map((p) => (
                <li key={p.file}>
                  <code className="font-mono">{p.file}</code>: {p.issues.map((i) => i.message).join('; ')}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* TAB 1: INSTALLED */}
        {overview && tab === 'installed' && (
          <>
            {extensions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] p-8 text-center space-y-2">
                <p className="font-semibold text-sm text-[var(--ink-primary)]">No extensions installed</p>
                <p className="text-[var(--ink-muted)] max-w-sm mx-auto">
                  Browse the directory, add one by URL, or drop a <code>distral-extension.json</code> into{' '}
                  <code className="font-mono">{overview.extensions_dir}</code>.
                </p>
                <div className="pt-1 flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTab('browse')}
                    className="px-3 py-1.5 rounded-sm btn-lit font-medium cursor-pointer"
                  >
                    Browse directory
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdding(true)}
                    className="px-3 py-1.5 rounded-sm border border-[var(--border-default)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    Add custom
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {extensions.map((ext) => {
                  const draft = drafts[ext.id] ?? draftFor(ext);
                  const changed = !sameDraft(ext, draft);
                  const needsPerms =
                    ext.enabled && ext.contributions.some((c) => c.missing_permissions.length > 0);
                  const isOpen = Boolean(expanded[ext.id]) || (ext.enabled && changed) || needsPerms;
                  return (
                    <section
                      key={ext.id}
                      aria-labelledby={`ext-${ext.id}`}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden"
                    >
                      {/* Compact summary row */}
                      <div className="px-4 py-3 flex items-start justify-between gap-3">
                        <ExtensionBrandBadge id={ext.id} name={ext.name} homepage={ext.homepage} />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 id={`ext-${ext.id}`} className="font-semibold text-xs text-[var(--ink-primary)]">
                              {ext.name}
                            </h3>
                            <span className="text-2xs text-[var(--ink-muted)]">
                              v{ext.version} · {ext.publisher.name}
                            </span>
                            {needsPerms && (
                              <span className="px-1.5 py-0.5 rounded-full text-2xs font-medium bg-[var(--status-amber-bg)] text-[var(--status-amber)]">
                                Needs permissions
                              </span>
                            )}
                          </div>
                          <p className="text-2xs text-[var(--ink-secondary)]">{ext.description}</p>
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {ext.contributions.map((c) => (
                              <span
                                key={`${c.kind}:${c.name}`}
                                className="px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-2xs text-[var(--ink-secondary)]"
                              >
                                {CONTRIBUTION_LABELS[c.kind][0]}: {c.title}
                              </span>
                            ))}
                            <span className="text-2xs text-[var(--ink-muted)]">
                              {ext.requested_permissions.length === 0
                                ? 'No permissions'
                                : `${ext.requested_permissions.length} permission${ext.requested_permissions.length === 1 ? '' : 's'}`}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 pt-0.5">
                          <button
                            type="button"
                            onClick={() => setExpanded((e) => ({ ...e, [ext.id]: !isOpen }))}
                            aria-expanded={isOpen}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            <span>Configure</span>
                            {isOpen ? (
                              <ChevronUp className="w-3 h-3" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="w-3 h-3" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={ext.enabled}
                            aria-label={ext.enabled ? `Turn off ${ext.name}` : `Turn on ${ext.name}`}
                            onClick={() => {
                              if (ext.enabled) {
                                void run(() => api.disableExtension(ext.id), `${ext.name} is off`);
                              } else {
                                void enable(ext);
                              }
                            }}
                            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition cursor-pointer ${
                              ext.enabled
                                ? 'bg-[var(--accent)] border-[var(--accent)]'
                                : 'bg-[var(--bg-subtle)] border-[var(--border-default)]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                                ext.enabled ? 'translate-x-4' : 'translate-x-0.5'
                              }`}
                            />
                          </button>
                        </div>
                      </div>

                      {/* Expandable configuration panel */}
                      {isOpen && (
                        <div className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 space-y-3">
                          <p className="text-2xs text-[var(--ink-muted)]">
                            <code className="font-mono">{ext.id}</code>
                            {ext.runtime_host ? ` · Calls ${ext.runtime_host}` : ' · Declarative only'}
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

                          {ext.requested_permissions.length > 0 && (
                            <fieldset className="space-y-1.5">
                              <legend className="text-2xs font-semibold text-[var(--ink-secondary)] mb-1">
                                Granted permissions
                              </legend>
                              {ext.requested_permissions.map((key) => (
                                <label key={key} className="flex items-start gap-2 cursor-pointer text-2xs">
                                  <input
                                    type="checkbox"
                                    className="mt-0.5 accent-[var(--accent)]"
                                    checked={draft.permissions.includes(key)}
                                    onChange={(e) =>
                                      setDrafts((d) => ({
                                        ...d,
                                        [ext.id]: {
                                          ...draft,
                                          permissions: toggleGrant(draft.permissions, key, e.target.checked),
                                        },
                                      }))
                                    }
                                  />
                                  <span>
                                    <code className="font-mono text-[var(--ink-primary)]">{key}</code>{' '}
                                    <span className="text-[var(--ink-secondary)]">{permissionText(key)}</span>
                                    {isWritePermission(key) && (
                                      <span className="ml-1 font-medium text-[var(--status-amber)]">Changes pages</span>
                                    )}
                                  </span>
                                </label>
                              ))}
                            </fieldset>
                          )}

                          <div className="flex flex-wrap items-center gap-2">
                            <label htmlFor={`ext-ws-${ext.id}`} className="text-2xs font-medium text-[var(--ink-secondary)]">
                              Workspaces
                            </label>
                            <input
                              id={`ext-ws-${ext.id}`}
                              type="text"
                              value={draft.workspaces}
                              onChange={(e) =>
                                setDrafts((d) => ({ ...d, [ext.id]: { ...draft, workspaces: e.target.value } }))
                              }
                              placeholder="All workspaces"
                              className="flex-1 min-w-[12rem] px-2 py-1 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm font-mono text-2xs"
                            />
                          </div>

                          {hasEventHandlers(ext) && <ExtensionDeliveries extensionId={ext.id} onError={setError} />}

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {(!ext.enabled || changed) && (
                              <button
                                type="button"
                                onClick={() => void enable(ext)}
                                className="px-3 py-1 rounded-sm btn-lit text-2xs font-medium cursor-pointer"
                              >
                                {ext.enabled ? 'Save changes' : 'Turn on'}
                              </button>
                            )}
                            {ext.has_signing_secret && (
                              <button
                                type="button"
                                onClick={() => void rotate(ext)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-2xs text-[var(--ink-secondary)] cursor-pointer"
                              >
                                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                                New signing secret
                              </button>
                            )}
                            {ext.source === 'admin' && (
                              <button
                                type="button"
                                onClick={() => void run(() => api.removeExtension(ext.id), `${ext.name} removed`)}
                                className="ml-auto px-2.5 py-1 rounded-sm text-2xs text-[var(--status-red)] hover:bg-[var(--status-red-bg)] cursor-pointer"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* TAB 2: BROWSE */}
        {overview && tab === 'browse' && (
          <ExtensionDirectory
            permissionText={permissionText}
            onAdded={async (name) => {
              onNotify?.(`${name} added. Review permissions and turn it on.`);
              setTab('installed');
              await refresh();
            }}
            onError={(message) => setError(message)}
          />
        )}
      </div>
    </dialog>
  );
}
