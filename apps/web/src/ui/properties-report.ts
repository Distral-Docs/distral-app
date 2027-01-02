import type { Ontology, OntologyQueryRow, PropertyValue } from '../api';

export function formatProperty(value: PropertyValue | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/** Columns for the pages shown: what the ontology declares for the type, then anything else they carry. */
export function propertyColumns(ontology: Ontology | null, pageType: string, rows: readonly OntologyQueryRow[]): string[] {
  const declared = pageType ? Object.keys(ontology?.types[pageType]?.properties ?? {}) : [];
  return [...new Set([...declared, ...rows.flatMap((row) => Object.keys(row.properties)).sort()])];
}

const HEADERS = ['Page', 'Path', 'Space', 'Type', 'Status', 'Verification'];

function cells(row: OntologyQueryRow, columns: readonly string[]): string[] {
  return [
    row.title,
    row.page_path,
    row.workspace,
    row.page_type,
    row.status,
    row.verification_status,
    ...columns.map((name) => formatProperty(row.properties[name])),
  ];
}

export function toCsv(rows: readonly OntologyQueryRow[], columns: readonly string[]): string {
  const cell = (text: string): string => {
    // A spreadsheet runs a cell that starts like this as a formula, and a page's text can be anyone's.
    const safe = /^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return `${[[...HEADERS, ...columns], ...rows.map((row) => cells(row, columns))].map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
}

export function toMarkdownTable(rows: readonly OntologyQueryRow[], columns: readonly string[]): string {
  const cell = (text: string) => text.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\s+/g, ' ');
  const line = (values: string[]) => `| ${values.join(' | ')} |`;
  const head = [...HEADERS.filter((h) => h !== 'Path'), ...columns];
  const body = rows.map((row) => {
    const [, path, ...rest] = cells(row, columns);
    return line([`[[${path}]]`, ...rest.map(cell)]);
  });
  return `${[line(head.map(cell)), line(head.map(() => '---')), ...body].join('\n')}\n`;
}
