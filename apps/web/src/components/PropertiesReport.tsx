import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileText, RefreshCw } from 'lucide-react';
import { api, type Ontology, type OntologyQueryRow, type PropertyValue } from '../api';
import { formatSpaceName } from '../ui/platform';

function formatValue(val: PropertyValue | undefined): string {
  if (val === undefined) return '—';
  if (Array.isArray(val)) return val.join(', ') || '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  return String(val);
}

function escapeCsvCell(text: string): string {
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function escapeMdCell(text: string): string {
  return text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
}

function downloadBlob(filename: string, mime: string, text: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function PropertiesReport({
  ontology,
  onOpenPage,
}: {
  ontology: Ontology | null;
  onOpenPage: (path: string) => void;
}) {
  const pageTypes = useMemo(() => {
    const keys = new Set<string>(Object.keys(ontology?.types ?? {}));
    for (const k of ['decision', 'spec', 'architecture', 'runbook', 'reference', 'guide', 'note']) {
      keys.add(k);
    }
    return [...keys];
  }, [ontology]);

  const [selectedType, setSelectedType] = useState<string>('decision');
  const [statusFilter, setStatusFilter] = useState<string>('active');
  const [freshnessFilter, setFreshnessFilter] = useState<string>('');
  const [groupBy, setGroupBy] = useState<string>('status');
  const [propName, setPropName] = useState<string>('');
  const [propValue, setPropValue] = useState<string>('');
  const [rows, setRows] = useState<OntologyQueryRow[]>([]);
  const [groups, setGroups] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const declaredProps = useMemo(() => {
    const fromOntology = Object.keys(ontology?.types?.[selectedType]?.properties ?? {});
    const fromRows = new Set<string>(fromOntology);
    for (const row of rows) {
      for (const k of Object.keys(row.properties ?? {})) fromRows.add(k);
    }
    return [...fromRows];
  }, [ontology, selectedType, rows]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const where =
        propName && propValue.trim()
          ? [{ property: propName, op: 'contains' as const, value: propValue.trim() }]
          : undefined;
      const res = await api.queryOntology({
        mode: 'filter',
        page_type: selectedType === 'all' ? undefined : selectedType,
        status: statusFilter || undefined,
        verification_status: freshnessFilter || undefined,
        where,
        group_by: groupBy || undefined,
        limit: 200,
      });
      setRows(res.items);
      setGroups(res.groups ?? {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load properties report');
    } finally {
      setLoading(false);
    }
  }, [selectedType, statusFilter, freshnessFilter, groupBy, propName, propValue]);

  useEffect(() => {
    void load();
  }, [load]);

  const exportCsv = () => {
    const headers = ['Title', 'Path', 'Workspace', 'Type', 'Status', 'Freshness', ...declaredProps];
    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) =>
        [
          r.title,
          r.page_path,
          r.workspace,
          r.page_type,
          r.status,
          r.verification_status,
          ...declaredProps.map((p) => formatValue(r.properties[p])),
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];
    downloadBlob(`distral-${selectedType}-report.csv`, 'text/csv;charset=utf-8', lines.join('\n'));
  };

  const exportMarkdown = () => {
    const headers = ['Title', 'Workspace', 'Status', 'Freshness', ...declaredProps];
    const lines = [
      `| ${headers.map(escapeMdCell).join(' | ')} |`,
      `| ${headers.map(() => '---').join(' | ')} |`,
      ...rows.map((r) => {
        const vals = [
          `[[${r.page_path}|${r.title}]]`,
          r.workspace,
          r.status,
          r.verification_status,
          ...declaredProps.map((p) => formatValue(r.properties[p])),
        ];
        return `| ${vals.map(escapeMdCell).join(' | ')} |`;
      }),
    ];
    downloadBlob(`distral-${selectedType}-report.md`, 'text/markdown;charset=utf-8', `${lines.join('\n')}\n`);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-[var(--ink-muted)] flex flex-col gap-1">
          Page type
          <select
            value={selectedType}
            onChange={(e) => {
              setSelectedType(e.target.value);
              setPropName('');
            }}
            className="px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-primary)]"
          >
            <option value="all">All types</option>
            {pageTypes.map((t) => (
              <option key={t} value={t}>
                {formatSpaceName(t)}
              </option>
            ))}
          </select>
        </label>

        <label className="text-xs text-[var(--ink-muted)] flex flex-col gap-1">
          Status
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-primary)]"
          >
            <option value="">Any status</option>
            <option value="active">Active</option>
            <option value="draft">Draft</option>
            <option value="superseded">Superseded</option>
            <option value="archived">Archived</option>
          </select>
        </label>

        <label className="text-xs text-[var(--ink-muted)] flex flex-col gap-1">
          Verification
          <select
            value={freshnessFilter}
            onChange={(e) => setFreshnessFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-primary)]"
          >
            <option value="">Any</option>
            <option value="verified">Verified</option>
            <option value="unverified">Unverified</option>
            <option value="expired">Expired</option>
          </select>
        </label>

        <label className="text-xs text-[var(--ink-muted)] flex flex-col gap-1">
          Group by
          <select
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value)}
            className="px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-primary)]"
          >
            <option value="status">Status</option>
            <option value="verification_status">Verification</option>
            <option value="workspace">Workspace</option>
            <option value="zone">Zone</option>
            {declaredProps.map((p) => (
              <option key={p} value={`property:${p}`}>
                {p}
              </option>
            ))}
          </select>
        </label>

        <label className="text-xs text-[var(--ink-muted)] flex flex-col gap-1">
          Filter property
          <select
            value={propName}
            onChange={(e) => setPropName(e.target.value)}
            className="px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-primary)]"
          >
            <option value="">None</option>
            {declaredProps.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>

        {propName && (
          <label className="text-xs text-[var(--ink-muted)] flex flex-col gap-1">
            Contains
            <input
              type="text"
              value={propValue}
              onChange={(e) => setPropValue(e.target.value)}
              placeholder="Value..."
              className="px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-primary)] w-32"
            />
          </label>
        )}

        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={rows.length === 0}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={exportMarkdown}
            disabled={rows.length === 0}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-50 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
            Export Markdown
          </button>
        </div>
      </div>

      {Object.keys(groups).length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="Group summary">
          {Object.entries(groups).map(([label, count]) => (
            <span
              key={label}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-xs text-[var(--ink-secondary)]"
            >
              <span className="font-medium text-[var(--ink-primary)]">{label}</span>
              <span className="text-[var(--ink-muted)]">{count}</span>
            </span>
          ))}
        </div>
      )}

      {error && (
        <p className="text-xs text-[var(--status-red-fg)] bg-[var(--status-red-bg)] px-3 py-2 rounded-sm">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-xs text-[var(--ink-muted)] py-6">Loading ontology report…</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-[var(--ink-muted)] py-6">No pages match these property filters.</p>
      ) : (
        <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-md">
          <table className="w-full text-xs">
            <thead className="bg-[var(--bg-subtle)] text-left text-[var(--ink-muted)]">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Page</th>
                <th scope="col" className="px-3 py-2 font-medium">Workspace</th>
                <th scope="col" className="px-3 py-2 font-medium">Zone</th>
                <th scope="col" className="px-3 py-2 font-medium">Freshness</th>
                {declaredProps.map((prop) => (
                  <th key={prop} scope="col" className="px-3 py-2 font-medium">
                    {prop}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.page_path} className="border-t border-[var(--border-subtle)]">
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    <button
                      type="button"
                      onClick={() => onOpenPage(row.page_path)}
                      className="font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
                    >
                      {row.title}
                    </button>
                  </th>
                  <td className="px-3 py-2 text-[var(--ink-secondary)]">{row.workspace}</td>
                  <td className="px-3 py-2 text-[var(--ink-secondary)]">{row.zone}</td>
                  <td className="px-3 py-2 text-[var(--ink-secondary)]">{row.verification_status}</td>
                  {declaredProps.map((prop) => (
                    <td key={prop} className="px-3 py-2 text-[var(--ink-secondary)]">
                      {formatValue(row.properties[prop])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
