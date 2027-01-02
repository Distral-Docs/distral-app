import type { DevDocsMetadata, OpenApiRef, PageFrontmatter } from '../api';
import { withBase } from './base-path';

/** The developer-docs fields of a page, as the editor holds them. Empty means not set. */
export interface DevDocsFields {
  section: string;
  version: string;
  spec_source: string;
  operation_id: string;
  method: string;
  path: string;
}

const KEYS = ['section', 'version', 'spec_source', 'operation_id', 'method', 'path'] as const;

export function devDocsFields(meta: DevDocsMetadata | undefined): DevDocsFields {
  const fields = {} as DevDocsFields;
  for (const key of KEYS) fields[key] = meta?.[key] ?? '';
  return fields;
}

/** What to save: null when every field is empty. `before` holds settings the editor doesn't show. */
export function devDocsToSave(fields: DevDocsFields, before: DevDocsMetadata | undefined): DevDocsMetadata | null {
  const meta: Record<string, unknown> = before?.llms_include === undefined ? {} : { llms_include: before.llms_include };
  for (const key of KEYS) if (fields[key].trim()) meta[key] = fields[key].trim();
  return Object.keys(meta).length > 0 ? (meta as DevDocsMetadata) : null;
}

/** The API operation a page documents in its own fields. */
export function operationOfPage(page: Pick<PageFrontmatter, 'dev_docs'>): OpenApiRef | null {
  const dev = page.dev_docs;
  if (!dev?.spec_source || !(dev.operation_id || (dev.method && dev.path))) return null;
  return { spec_source: dev.spec_source, operation_id: dev.operation_id, method: dev.method, path: dev.path };
}

/** Where the details of an operation come from: the signed-in API, or the public docs. */
export function operationUrl(ref: OpenApiRef, isPublic: boolean): string {
  const params = new URLSearchParams({ spec_source: ref.spec_source });
  for (const key of ['operation_id', 'method', 'path'] as const) if (ref[key]) params.set(key, ref[key]);
  return withBase(`${isPublic ? '/public' : ''}/api/openapi/operation?${params.toString()}`);
}

/**
 * Reads an ```openapi block: `spec_source: ...` and `operation_id: ...` lines, or the same as JSON.
 * The same as the server's `parseOpenApiFence` in @distral/shared.
 */
export function parseOpenApiFence(source: string): OpenApiRef | null {
  const keys = ['spec_source', 'operation_id', 'method', 'path'] as const;
  const values: Partial<Record<(typeof keys)[number], string>> = {};
  const text = source.trim();
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      for (const key of keys) {
        const value = parsed[key];
        if (typeof value === 'string') values[key] = value;
      }
    } catch {
      return null;
    }
  } else {
    for (const line of text.split('\n')) {
      const colon = line.indexOf(':');
      const key = keys.find((k) => k === line.slice(0, colon).trim());
      const value = line.slice(colon + 1).trim();
      const quoted = value.length > 1 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]);
      if (key) values[key] = quoted ? value.slice(1, -1) : value;
    }
  }
  const { spec_source, ...rest } = values;
  if (!spec_source || !(rest.operation_id || (rest.method && rest.path))) return null;
  return { spec_source, ...rest };
}
