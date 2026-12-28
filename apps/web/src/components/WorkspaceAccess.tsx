import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
import type { UserRole, WorkspaceGrant } from '../api';
import { formatSpaceName } from '../ui/platform';
import { accessTo, withAccess, workspaceChoices, workspaceSlug, type AccessLevel } from '../ui/workspace-access';

/**
 * Picks the workspaces a person sees: all of them, or chosen ones with read or
 * edit access each. No grants means all, as on the server; "chosen" with none
 * ticked is reported as invalid, so nobody is given everything by accident.
 */
export function WorkspaceAccess({
  spaces,
  grants,
  role,
  onChange,
}: {
  spaces: readonly string[];
  grants: WorkspaceGrant[];
  role: UserRole;
  /** `complete` is false while "Only these" is chosen with nothing ticked. */
  onChange: (grants: WorkspaceGrant[], complete: boolean) => void;
}) {
  const id = useId();
  const [limited, setLimited] = useState(grants.length > 0);
  const [extra, setExtra] = useState('');
  const canEdit = role !== 'viewer';
  const change = (next: WorkspaceGrant[]) => onChange(next, next.length > 0);
  const set = (workspace: string, level: AccessLevel) => change(withAccess(grants, workspace, level));

  function addTyped() {
    const slug = workspaceSlug(extra);
    if (!slug) return;
    if (accessTo(grants, slug) === 'none') set(slug, canEdit ? 'write' : 'read');
    setExtra('');
  }

  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">Workspaces</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-[var(--ink-primary)]">
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="radio"
            name={`${id}-scope`}
            checked={!limited}
            onChange={() => {
              setLimited(false);
              onChange([], true);
            }}
            className="accent-[var(--accent)]"
          />
          All workspaces, new ones too
        </label>
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="radio"
            name={`${id}-scope`}
            checked={limited}
            onChange={() => {
              setLimited(true);
              change(grants);
            }}
            className="accent-[var(--accent)]"
          />
          Only these
        </label>
      </div>
      {limited && (
        <>
          <ul className="max-h-56 overflow-y-auto app-scroll rounded-sm border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
            {workspaceChoices(spaces, grants).map((ws) => {
              const level = accessTo(grants, ws);
              const name = formatSpaceName(ws);
              return (
                <li key={ws} className="flex items-center justify-between gap-3 px-2.5 min-h-9">
                  <label className="flex-1 min-w-0 inline-flex items-center gap-2 py-2 text-xs text-[var(--ink-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={level !== 'none'}
                      onChange={(e) => set(ws, e.target.checked ? (canEdit ? 'write' : 'read') : 'none')}
                      className="accent-[var(--accent)]"
                    />
                    <span className="truncate">{name}</span>
                  </label>
                  {canEdit && level !== 'none' && (
                    <select
                      aria-label={`Access to ${name}`}
                      value={level}
                      onChange={(e) => set(ws, e.target.value as AccessLevel)}
                      className="px-1.5 py-1 text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-sm"
                    >
                      <option value="write">Can edit</option>
                      <option value="read">Can read</option>
                    </select>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex items-center gap-1.5">
            <input
              aria-label="Add a workspace that has no pages yet"
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                // Not a submit of the form around it.
                e.preventDefault();
                addTyped();
              }}
              placeholder="A workspace that has no pages yet"
              className="flex-1 min-w-0 px-2 py-1 text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              onClick={addTyped}
              disabled={!workspaceSlug(extra)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-sm border border-[var(--border-subtle)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-default)] disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              Add
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
}
