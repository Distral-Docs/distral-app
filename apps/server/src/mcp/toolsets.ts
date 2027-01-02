/**
 * Toolset profiles for scoping the MCP endpoint (`/mcp?tools=...` or `X-Distral-Tools`).
 *
 * Callers can request any comma-separated combination of atomic toolsets, named presets,
 * or `extensions`. Omitting the parameter (or passing `full`) exposes all 34 built-in tools
 * plus enabled extension tools and prompts, preserving full backwards compatibility.
 */

export const ATOMIC_TOOLSETS = {
  core: [
    'search_knowledge',
    'read_page',
    'list_pages',
    'get_revision',
    'create_page',
    'update_page',
    'link_pages',
    'get_schema',
    'query_ontology',
    'suggest_route',
    'find_affected_pages',
    'reconcile_conflict',
  ],
  reconcile: [
    'ingest_observation',
    'query_knowledge',
    'explain_claim',
    'reconcile_claims',
  ],
  brainstorm: [
    'capture_brainstorm',
    'extract_actions',
  ],
  review: [
    'propose_change',
    'list_proposals',
    'resolve_proposal',
    'list_freshness',
  ],
  collab: [
    'list_comments',
    'add_comment',
    'resolve_comment',
    'list_notifications',
    'mark_notifications_read',
  ],
  admin: [
    'move_page',
    'delete_page',
    'list_trash',
    'restore_page',
    'capture_raw_source',
  ],
  import: [
    'list_import_sources',
    'import_documents',
    'get_import_status',
  ],
} as const satisfies Record<string, readonly string[]>;

export type AtomicToolsetName = keyof typeof ATOMIC_TOOLSETS;

export const ALL_BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.values(ATOMIC_TOOLSETS).flat(),
);

export const TOOLSET_PRESETS = {
  full: Array.from(ALL_BUILTIN_TOOL_NAMES),
  reader: [
    'search_knowledge',
    'read_page',
    'list_pages',
    'get_revision',
    'get_schema',
    'query_ontology',
    'find_affected_pages',
    'query_knowledge',
    'explain_claim',
  ],
  voice: [
    'search_knowledge',
    'read_page',
    'create_page',
    'update_page',
    'capture_brainstorm',
    'extract_actions',
    'query_knowledge',
    'ingest_observation',
  ],
  coding: [
    ...ATOMIC_TOOLSETS.core,
    ...ATOMIC_TOOLSETS.reconcile,
    ...ATOMIC_TOOLSETS.brainstorm,
    ...ATOMIC_TOOLSETS.review,
  ],
} as const satisfies Record<string, readonly string[]>;

export type ToolsetPresetName = keyof typeof TOOLSET_PRESETS;

export const VALID_TOOLSET_NAMES: readonly string[] = [
  ...Object.keys(ATOMIC_TOOLSETS),
  ...Object.keys(TOOLSET_PRESETS),
  'extensions',
];

export interface ParsedToolsetFilter {
  /** Normalized comma-joined specification (e.g. `"voice"` or `"core,reconcile"`). */
  raw: string;
  /** True when all built-in tools and extensions are enabled. */
  isFull: boolean;
  /** Built-in tool names allowed under this filter. */
  allowedBuiltins: ReadonlySet<string>;
  /** True when enabled extension tools (`<ext>__<tool>`) and prompts should be registered. */
  includeExtensions: boolean;
}

export const FULL_TOOLSET_FILTER: ParsedToolsetFilter = {
  raw: 'full',
  isFull: true,
  allowedBuiltins: ALL_BUILTIN_TOOL_NAMES,
  includeExtensions: true,
};

/** What a credential pinned to a snapshot may use: everything else reads or changes the current wiki. */
export const SNAPSHOT_PINNED_TOOLS: ReadonlySet<string> = new Set(['search_knowledge', 'read_page', 'list_pages']);

/** Cuts a filter down to the tools that can read a snapshot, and leaves extensions out. */
export function pinnedToolsetFilter(filter: ParsedToolsetFilter): ParsedToolsetFilter {
  return {
    raw: 'snapshot',
    isFull: false,
    allowedBuiltins: new Set([...SNAPSHOT_PINNED_TOOLS].filter((name) => filter.allowedBuiltins.has(name))),
    includeExtensions: false,
  };
}

export function parseToolsetSpec(
  raw: string | null | undefined,
): { ok: true; filter: ParsedToolsetFilter } | { ok: false; unknown: string[] } {
  if (raw == null || raw.trim() === '') {
    return { ok: true, filter: FULL_TOOLSET_FILTER };
  }

  const parts = raw.split(',').map((part) => part.trim().toLowerCase());
  const unknown: string[] = [];
  const normalized: string[] = [];
  const allowedBuiltins = new Set<string>();
  let includeExtensions = false;

  for (const part of parts) {
    if (part === '') {
      unknown.push('');
      continue;
    }
    if (part === 'extensions') {
      includeExtensions = true;
      normalized.push(part);
      continue;
    }
    if (part in ATOMIC_TOOLSETS) {
      for (const name of ATOMIC_TOOLSETS[part as AtomicToolsetName]) {
        allowedBuiltins.add(name);
      }
      normalized.push(part);
      continue;
    }
    if (part in TOOLSET_PRESETS) {
      const preset = part as ToolsetPresetName;
      for (const name of TOOLSET_PRESETS[preset]) {
        allowedBuiltins.add(name);
      }
      if (preset === 'full') {
        includeExtensions = true;
      }
      normalized.push(part);
      continue;
    }
    unknown.push(part);
  }

  if (unknown.length > 0) {
    return { ok: false, unknown };
  }

  const isFull = includeExtensions && allowedBuiltins.size === ALL_BUILTIN_TOOL_NAMES.size;
  return {
    ok: true,
    filter: {
      raw: normalized.join(','),
      isFull,
      allowedBuiltins,
      includeExtensions,
    },
  };
}
