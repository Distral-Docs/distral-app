import { useEffect, useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { api, type ExtensionDirectoryListing, type ExtensionPermissionKey } from '../api';
import { describeKinds, directoryEntryState } from '../ui/extension-logic';

/**
 * Extensions from the directories this server reads (EXTENSIONS_DIRECTORY_URLS). Adding one
 * fetches its manifest and adds it switched off; the admin still turns it on and grants
 * permissions on its card. Shows nothing when no directory is set up.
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

  if (!directories || directories.length === 0) return null;

  return (
    <section aria-labelledby="extension-directory-title" className="space-y-3">
      <h3 id="extension-directory-title" className="text-xs font-semibold text-[var(--ink-primary)]">
        Browse
      </h3>
      {directories.map((dir) => (
        <div key={dir.url} className="rounded-lg border border-[var(--border-subtle)] overflow-hidden">
          <div className="px-4 py-2 bg-[var(--bg-subtle)] flex items-center gap-2">
            <span className="font-medium text-[var(--ink-primary)]">{dir.name ?? 'Extension directory'}</span>
            <span className="truncate font-mono text-2xs text-[var(--ink-muted)]">{dir.url}</span>
          </div>
          {dir.error && <p className="px-4 py-3 text-2xs text-[var(--status-red)]">{dir.error}</p>}
          <ul className="divide-y divide-[var(--border-subtle)]">
            {dir.entries.map((entry) => {
              const state = directoryEntryState(entry);
              return (
                <li key={entry.id} className="px-4 py-3 flex gap-3 items-start">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-[var(--ink-primary)]">
                      <span className="font-medium">{entry.name}</span>{' '}
                      <span className="text-[var(--ink-muted)]">
                        v{entry.version} · {entry.publisher.name}
                      </span>
                    </p>
                    <p className="text-[var(--ink-secondary)]">{entry.description}</p>
                    {entry.kinds.length > 0 && <p className="text-2xs text-[var(--ink-muted)]">Adds: {describeKinds(entry.kinds)}</p>}
                    <p className="text-2xs text-[var(--ink-muted)]">
                      {entry.permissions.length === 0
                        ? 'Asks for no permissions.'
                        : `Asks to: ${entry.permissions.map((p) => permissionText(p).replace(/\.$/, '').toLowerCase()).join('; ')}.`}
                    </p>
                    {entry.homepage && (
                      <a
                        href={entry.homepage}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1 text-2xs text-[var(--ink-secondary)] underline"
                      >
                        More about it <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                  {state.kind === 'added' ? (
                    <span className="shrink-0 px-3 py-1 text-2xs text-[var(--ink-muted)]">Added</span>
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
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1 rounded-sm border border-[var(--border-default)] hover:border-[var(--accent)] text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                    >
                      {busy === entry.id && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
                      {state.kind === 'newer' ? `Update from v${state.from}` : 'Add'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <p className="text-2xs text-[var(--ink-muted)]">
        Added extensions start switched off. Check what each asks for on its card before you turn it on.
      </p>
    </section>
  );
}
