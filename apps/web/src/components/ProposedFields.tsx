import type { ChangeProposal } from '../api';
import { formatProperty } from '../ui/properties-report';

/** Typed fields a proposal sets. They aren't in the diff, so they are named before anyone approves it. */
export function ProposedFields({ payload }: { payload: ChangeProposal['payload'] }) {
  const { properties, relations, code_paths } = payload ?? {};
  const fields: Array<[string, string]> = [
    ...Object.entries(properties ?? {}).map(([name, value]): [string, string] => [name, formatProperty(value)]),
    ...(relations ?? []).map(({ rel, to }): [string, string] => [rel.replaceAll('_', ' '), to]),
    ...(code_paths ?? []).map((glob): [string, string] => ['code', glob]),
  ];
  // An empty list is a change too: it takes away what the page has.
  const clears = [
    ...(properties && !Object.keys(properties).length ? ['properties'] : []),
    ...(relations && !relations.length ? ['relations'] : []),
    ...(code_paths && !code_paths.length ? ['code files'] : []),
  ];
  if (!fields.length && !clears.length) return null;
  return (
    <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] text-xs">
      <p className="text-[var(--ink-muted)]">{payload?.operation === 'update' ? 'Also sets, in place of what the page has now' : 'Also sets'}</p>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {fields.map(([name, value], i) => (
          <div key={i} className="contents">
            <dt className="text-[var(--ink-muted)]">{name}</dt>
            <dd className="min-w-0 break-words text-[var(--ink-primary)]">{value}</dd>
          </div>
        ))}
        {clears.map((what) => (
          <div key={what} className="contents">
            <dt className="text-[var(--ink-muted)]">{what}</dt>
            <dd className="text-[var(--ink-primary)]">none</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
