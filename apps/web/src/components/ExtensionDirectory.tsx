import { useEffect, useState } from 'react';
import { ExternalLink, Loader2, Search } from 'lucide-react';
import { api, type ExtensionDirectoryListing, type ExtensionPermissionKey } from '../api';
import { describeKinds, directoryEntryState } from '../ui/extension-logic';
import { ExtensionBrandBadge } from './BrandIcons';

/**
 * Extensions from the directories this server reads (EXTENSIONS_DIRECTORY_URLS). Adding one
 * fetches its manifest and adds it switched off; the admin still turns it on and grants
 * permissions on its card.
 */
export function ExtensionDirectory({
  permissionText,
  onAdded,
  onError,
}: {
  permissionText: (key: ExtensionPermissionKey) => string;
  onAdded: (name: string) => Promise<void> | void;
  onError: (message: string) => void;
}) {
  const [directories, setDirectories] = useState<ExtensionDirectoryListing[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const load = async () => {
    try {
      setDirectories((await api.extensionDirectories()).directories);
    } catch {
      setDirectories([]);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  if (!directories) {
    return <p className="py-6 text-center text-2xs text-[var(--ink-muted)]">Loading extension directory…</p>;
  }
  if (directories.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-[var(--border-default)] p-8 text-center space-y-1">
        <p className="font-semibold text-sm text-[var(--ink-primary)]">No directories configured</p>
        <p className="text-2xs text-[var(--ink-muted)]">
          Use <strong>Add custom</strong> above to install from a manifest URL or JSON, or configure{' '}
          <code>EXTENSIONS_DIRECTORY_URLS</code>.
        </p>
      </div>
    );
  }

  const q = query.trim().toLowerCase();

  return (
    <section aria-labelledby="extension-directory-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="extension-directory-title" className="text-xs font-semibold text-[var(--ink-primary)]">
          Extension Directory
        </h3>
        <div className="relative">
          <Search
            className="w-3 h-3 text-[var(--ink-faint)] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search extensions…"
            aria-label="Search extension directory"
            className="pl-6 pr-2.5 py-1 w-48 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-sm text-2xs focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      {directories.map((dir) => {
        const filtered = q
          ? dir.entries.filter(
              (e) =>
                e.name.toLowerCase().includes(q) ||
                e.description.toLowerCase().includes(q) ||
                e.kinds.some((k) => k.toLowerCase().includes(q)),
            )
          : dir.entries;
        return (
          <div key={dir.url} className="rounded-lg border border-[var(--border-subtle)] overflow-hidden">
            <div className="px-4 py-2 bg-[var(--bg-subtle)] flex items-center justify-between gap-2">
              <span className="font-semibold text-2xs text-[var(--ink-primary)]">
                {dir.name ?? 'Extension directory'}
              </span>
              <span className="text-2xs text-[var(--ink-muted)] tabular-nums">
                {filtered.length} {filtered.length === 1 ? 'listing' : 'listings'}
              </span>
            </div>
            {dir.error && <p className="px-4 py-3 text-2xs text-[var(--status-red)]">{dir.error}</p>}
            {filtered.length === 0 ? (
              <p className="px-4 py-4 text-center text-2xs text-[var(--ink-muted)]">
                No matching extensions found.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {filtered.map((entry) => {
                  const state = directoryEntryState(entry);
                  return (
                    <li key={entry.id} className="px-4 py-3 flex gap-3 items-start">
                      <ExtensionBrandBadge id={entry.id} name={entry.name} homepage={entry.homepage} />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-xs text-[var(--ink-primary)]">{entry.name}</span>
                          <span className="text-2xs text-[var(--ink-muted)]">
                            v{entry.version} · {entry.publisher.name}
                          </span>
                          <span
                            className="px-1.5 py-0.5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-2xs text-[var(--ink-secondary)]"
                            title={
                              entry.permissions.length > 0
                                ? entry.permissions.map((p) => permissionText(p)).join(' ')
                                : 'No permissions requested'
                            }
                          >
                            {entry.permissions.length === 0
                              ? 'No extra permissions'
                              : `${entry.permissions.length} permission${entry.permissions.length === 1 ? '' : 's'}`}
                          </span>
                        </div>
                        <p className="text-2xs text-[var(--ink-secondary)]">{entry.description}</p>
                        <div className="flex flex-wrap items-center gap-2 text-2xs text-[var(--ink-muted)]">
                          {entry.kinds.length > 0 && <span>Adds: {describeKinds(entry.kinds)}</span>}
                          {entry.homepage && (
                            <a
                              href={entry.homepage}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-0.5 text-[var(--ink-secondary)] hover:underline"
                            >
                              Learn more <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </div>
                      {state.kind === 'added' ? (
                        <span className="shrink-0 px-3 py-1 text-2xs font-medium text-[var(--ink-muted)]">Added</span>
                      ) : (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={async () => {
                            setBusy(entry.id);
                            try {
                              const res = await api.addExtensionFromUrl(entry.manifest_url);
                              await onAdded(res.extension.name);
                              await load();
                            } catch (err) {
                              onError(err instanceof Error ? err.message : `${entry.name} was not added.`);
                            } finally {
                              setBusy(null);
                            }
                          }}
                          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1 rounded-sm border border-[var(--border-default)] hover:border-[var(--accent)] hover:text-[var(--accent)] text-2xs font-medium text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                        >
                          {busy === entry.id && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
                          {state.kind === 'newer' ? `Update v${state.from}` : 'Add'}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
      <p className="text-2xs text-[var(--ink-muted)]">
        Added extensions start switched off so you can review permissions first.
      </p>
    </section>
  );
}
