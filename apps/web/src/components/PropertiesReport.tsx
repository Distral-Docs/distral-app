import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import { api, type Ontology, type OntologyQueryRequest, type OntologyQueryResponse, type OntologyQueryRow } from '../api';
import { formatSpaceName } from '../ui/platform';
import { formatProperty, propertyColumns, toCsv, toMarkdownTable } from '../ui/properties-report';
import { ErrorRecoveryBanner, ListViewSkeleton } from './UiStates';

const PAGE = 200;
const FIELD =
  'px-2 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)]';
const VERIFICATION: Record<string, string> = { verified: 'Verified', expired: 'Needs review', unverified: 'Not verified' };

function download(filename: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Pages as a table of their typed properties, with filters, counts and a download. */
export function PropertiesReport({
  ontology,
  pageTypes,
  spaces,
  onOpenPage,
}: {
  ontology: Ontology | null;
  pageTypes: string[];
  spaces: string[];
  onOpenPage: (path: string) => void;
}) {
  const [pageType, setPageType] = useState('');
  const [space, setSpace] = useState('');
  const [status, setStatus] = useState('active');
  const [verification, setVerification] = useState('');
  const [groupBy, setGroupBy] = useState('status');
  const [property, setProperty] = useState('');
  const [text, setText] = useState('');
  const [result, setResult] = useState<OntologyQueryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);

  const query = useMemo<OntologyQueryRequest>(
    () => ({
      ...(pageType ? { page_type: pageType } : {}),
      ...(space ? { workspace: space } : {}),
      ...(status ? { status } : {}),
      ...(verification ? { verification_status: verification } : {}),
      ...(property ? { where: [text.trim() ? { property, op: 'contains', value: text.trim() } : { property, op: 'exists' }] } : {}),
      group_by: groupBy,
      sort_by: 'title',
      sort_dir: 'asc',
      limit: PAGE,
    }),
    [pageType, space, status, verification, property, text, groupBy],
  );

  useEffect(() => {
    let cancelled = false;
    // A short wait, so typing a value asks once and not once a letter.
    const timer = setTimeout(() => {
      api
        .queryOntology(query)
        .then((res) => {
          if (cancelled) return;
          setResult(res);
          setError(null);
        })
        .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : 'Couldn’t load the report'));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, attempt]);

  const rows = result?.items ?? [];
  const columns = useMemo(() => propertyColumns(ontology, pageType, result?.items ?? []), [ontology, pageType, result]);

  const exportAs = async (kind: 'csv' | 'md') => {
    setExporting(true);
    try {
      const all: OntologyQueryRow[] = [];
      for (;;) {
        const next = await api.queryOntology({ ...query, offset: all.length });
        all.push(...next.items);
        if (next.items.length === 0 || all.length >= next.total) break;
      }
      const names = propertyColumns(ontology, pageType, all);
      const filename = `distral-${pageType || 'pages'}.${kind}`;
      if (kind === 'csv') download(filename, 'text/csv;charset=utf-8', toCsv(all, names));
      else download(filename, 'text/markdown;charset=utf-8', toMarkdownTable(all, names));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t export the report');
    } finally {
      setExporting(false);
    }
  };

  const choose = (label: string, value: string, set: (v: string) => void, options: ReactNode) => (
    <label className="flex flex-col gap-1 text-2xs text-[var(--ink-muted)]">
      {label}
      <select value={value} onChange={(e) => set(e.target.value)} className={`${FIELD} cursor-pointer`}>
        {options}
      </select>
    </label>
  );

  return (
    <section aria-label="Page properties" className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        {choose(
          'Page type',
          pageType,
          (v) => {
            setPageType(v);
            setProperty('');
            setGroupBy('status');
          },
          <>
            <option value="">All types</option>
            {pageTypes.map((t) => (
              <option key={t} value={t}>
                {formatSpaceName(t)}
              </option>
            ))}
          </>,
        )}
        {spaces.length > 1 &&
          choose(
            'Workspace',
            space,
            setSpace,
            <>
              <option value="">All</option>
              {spaces.map((s) => (
                <option key={s} value={s}>
                  {formatSpaceName(s)}
                </option>
              ))}
            </>,
          )}
        {choose(
          'Status',
          status,
          setStatus,
          <>
            <option value="">Any</option>
            <option value="active">Active</option>
            <option value="draft">Draft</option>
            <option value="superseded">Superseded</option>
            <option value="archived">Archived</option>
          </>,
        )}
        {choose(
          'Verification',
          verification,
          setVerification,
          <>
            <option value="">Any</option>
            {Object.entries(VERIFICATION).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </>,
        )}
        {choose(
          'Property',
          property,
          setProperty,
          <>
            <option value="">Any</option>
            {[...new Set([...columns, ...(property ? [property] : [])])].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </>,
        )}
        {property && (
          <label className="flex flex-col gap-1 text-2xs text-[var(--ink-muted)]">
            Contains
            <input type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Any value" className={`${FIELD} w-32`} />
          </label>
        )}
        {choose(
          'Count by',
          groupBy,
          setGroupBy,
          <>
            <option value="status">Status</option>
            <option value="verification_status">Verification</option>
            <option value="page_type">Page type</option>
            <option value="workspace">Workspace</option>
            {columns.map((p) => (
              <option key={p} value={`property:${p}`}>
                {p}
              </option>
            ))}
          </>,
        )}
        <div className="ml-auto flex items-center gap-2">
          {(['csv', 'md'] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => void exportAs(kind)}
              disabled={exporting || rows.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              {kind === 'csv' ? 'CSV' : 'Markdown'}
            </button>
          ))}
        </div>
      </div>

      {error && <ErrorRecoveryBanner message={error} onRetry={() => setAttempt((n) => n + 1)} />}

      {!result && !error && <ListViewSkeleton />}

      {result && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ink-muted)]" role="status">
            <span className="text-[var(--ink-primary)] font-medium">
              {result.total} {result.total === 1 ? 'page' : 'pages'}
              {result.total > rows.length && `, first ${rows.length} shown`}
            </span>
            {result.groups?.map(({ value, count }) => (
              <span key={value}>
                {VERIFICATION[value] ?? value} <span className="text-[var(--ink-primary)]">{count}</span>
              </span>
            ))}
          </div>
          {rows.length === 0 ? (
            <p className="py-6 text-xs text-[var(--ink-muted)]">No page matches these filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <caption className="sr-only">Pages and their properties, filtered as above</caption>
                <thead className="text-left text-[var(--ink-muted)]">
                  <tr>
                    {['Page', ...(pageType ? [] : ['Type']), 'Workspace', 'Verification', ...columns].map((name) => (
                      <th key={name} scope="col" className="pr-6 py-2 font-medium whitespace-nowrap">
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.page_path} className="border-t border-[var(--border-subtle)] align-top text-[var(--ink-secondary)]">
                      <th scope="row" className="pr-6 py-2 text-left font-normal">
                        <button
                          type="button"
                          onClick={() => onOpenPage(row.page_path)}
                          className="text-left text-[var(--ink-primary)] font-medium hover:underline cursor-pointer"
                        >
                          {row.title}
                        </button>
                      </th>
                      {!pageType && <td className="pr-6 py-2">{formatSpaceName(row.page_type)}</td>}
                      <td className="pr-6 py-2">{formatSpaceName(row.workspace)}</td>
                      <td className="pr-6 py-2 whitespace-nowrap">{VERIFICATION[row.verification_status] ?? row.verification_status}</td>
                      {columns.map((name) => (
                        <td key={name} className="pr-6 py-2">
                          {formatProperty(row.properties[name])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
