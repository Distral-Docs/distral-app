import { trimCharEnd } from './text.js';

/** One operation of an OpenAPI file under `docs/`, by its id or by method and path. */
export interface OpenApiRef {
  spec_source: string;
  operation_id?: string;
  method?: string;
  path?: string;
}

const REF_KEYS = ['spec_source', 'operation_id', 'method', 'path'] as const;

/** Reads an ```openapi block: `spec_source: ...` and `operation_id: ...` lines, or the same as JSON. */
export function parseOpenApiFence(source: string): OpenApiRef | null {
  const values: Partial<Record<(typeof REF_KEYS)[number], string>> = {};
  const text = source.trim();
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      for (const key of REF_KEYS) if (typeof parsed[key] === 'string') values[key] = parsed[key];
    } catch {
      return null;
    }
  } else {
    for (const line of text.split('\n')) {
      const colon = line.indexOf(':');
      const key = REF_KEYS.find((k) => k === line.slice(0, colon).trim());
      const value = line.slice(colon + 1).trim();
      const quoted = value.length > 1 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]);
      if (key) values[key] = quoted ? value.slice(1, -1) : value;
    }
  }
  const { spec_source, ...rest } = values;
  if (!spec_source || !(rest.operation_id || (rest.method && rest.path))) return null;
  return { spec_source, ...rest };
}

/** Every operation a page shows in an ```openapi block. */
export function extractOpenApiRefs(markdown: string): OpenApiRef[] {
  const refs: OpenApiRef[] = [];
  let fence: { marker: string; openapi: boolean; lines: string[] } | null = null;
  for (const raw of markdown.split('\n')) {
    const line = trimCharEnd(raw, '\r');
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
      if (open) fence = { marker: open[1]!, openapi: open[2]!.trim().split(/\s/)[0]!.toLowerCase() === 'openapi', lines: [] };
      continue;
    }
    const close = line.trim();
    if (close.length >= fence.marker.length && close === fence.marker[0]!.repeat(close.length)) {
      const ref = fence.openapi ? parseOpenApiFence(fence.lines.join('\n')) : null;
      if (ref) refs.push(ref);
      fence = null;
      continue;
    }
    fence.lines.push(line);
  }
  return refs;
}
