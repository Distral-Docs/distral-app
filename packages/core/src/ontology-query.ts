import {
  DEFAULT_REVIEW_INTERVAL_DAYS,
  PageFrontmatterSchema,
  ValidationError,
  deriveVerificationStatus,
  evaluatePageFreshness,
  inferZoneFromPath,
  normalizeWikiPath,
  type AuthPrincipal,
  type Ontology,
  type PageFrontmatter,
  type PageStatus,
  type PageType,
  type PageZone,
  type PropertyValue,
  type VerificationStatus,
} from '@distral/shared';
import type { SearchIndex } from './search-index.js';

export type PropertyFilterOp = 'eq' | 'neq' | 'in' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists';

export interface PropertyFilterClause {
  property: string;
  op: PropertyFilterOp;
  value?: PropertyValue;
}

export interface OntologyQueryInput {
  mode?: 'filter' | 'traverse';
  workspace?: string;
  zone?: PageZone;
  page_type?: PageType | PageType[];
  status?: PageStatus | PageStatus[];
  tags?: string[];
  verification_status?: VerificationStatus | VerificationStatus[];
  where?: PropertyFilterClause[];
  group_by?: string;
  sort_by?: 'title' | 'updated_at' | 'page_type' | 'status' | `property:${string}`;
  sort_dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  // Traversal options (mode: 'traverse')
  from_page?: string;
  rel?: string | string[];
  direction?: 'outgoing' | 'incoming' | 'both';
  max_hops?: number;
}

export interface OntologyQueryRow {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  zone: PageZone;
  page_type: PageType;
  status: PageStatus;
  tags: string[];
  properties: Record<string, PropertyValue>;
  relations: Array<{ rel: string; to: string }>;
  verification_status: VerificationStatus;
  updated_at: string;
  revision: string;
  hop?: number;
}

export interface OntologyTraversalEdge {
  from: string;
  to: string;
  rel: string;
  inverse?: string;
}

export interface OntologyQueryResult {
  mode: 'filter' | 'traverse';
  total: number;
  items: OntologyQueryRow[];
  groups?: Record<string, number>;
  edges?: OntologyTraversalEdge[];
  root_page?: string;
  max_hops?: number;
}

function parseFrontmatter(raw: string): PageFrontmatter | null {
  try {
    const parsed = PageFrontmatterSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function matchesPropertyClause(
  props: Record<string, PropertyValue>,
  clause: PropertyFilterClause,
): boolean {
  const present = Object.prototype.hasOwnProperty.call(props, clause.property);
  const actual = props[clause.property];
  if (clause.op === 'exists') {
    const expected = clause.value === undefined ? true : Boolean(clause.value);
    return present === expected;
  }
  if (!present || actual === undefined) {
    return clause.op === 'neq';
  }
  const target = clause.value;
  switch (clause.op) {
    case 'eq':
      return actual === target || (Array.isArray(actual) && Array.isArray(target) && JSON.stringify(actual) === JSON.stringify(target));
    case 'neq':
      return actual !== target;
    case 'in':
      if (!Array.isArray(target)) return false;
      if (Array.isArray(actual)) return actual.some((v) => target.includes(v));
      return target.map(String).includes(String(actual));
    case 'contains':
      if (Array.isArray(actual)) {
        const needle = String(target ?? '').toLowerCase();
        return actual.some((v) => v.toLowerCase().includes(needle));
      }
      return String(actual).toLowerCase().includes(String(target ?? '').toLowerCase());
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const aNum = typeof actual === 'number' ? actual : Date.parse(String(actual));
      const bNum = typeof target === 'number' ? target : Date.parse(String(target ?? ''));
      if (Number.isNaN(aNum) || Number.isNaN(bNum)) {
        const cmp = String(actual).localeCompare(String(target ?? ''));
        return clause.op === 'gt' ? cmp > 0 : clause.op === 'gte' ? cmp >= 0 : clause.op === 'lt' ? cmp < 0 : cmp <= 0;
      }
      return clause.op === 'gt' ? aNum > bNum : clause.op === 'gte' ? aNum >= bNum : clause.op === 'lt' ? aNum < bNum : aNum <= bNum;
    }
    default:
      return false;
  }
}

function resolveRef(
  ref: string,
  byPath: Map<string, OntologyQueryRow>,
  byId: Map<string, OntologyQueryRow>,
): OntologyQueryRow | null {
  const byIdHit = byId.get(ref);
  if (byIdHit) return byIdHit;
  try {
    return byPath.get(normalizeWikiPath(ref)) ?? null;
  } catch {
    return null;
  }
}

function toArray<T>(v: T | T[] | undefined): T[] | null {
  if (v === undefined) return null;
  return Array.isArray(v) ? v : [v];
}

function bucketKey(row: OntologyQueryRow, groupBy: string): string {
  if (groupBy === 'page_type') return row.page_type;
  if (groupBy === 'status') return row.status;
  if (groupBy === 'workspace') return row.workspace;
  if (groupBy === 'zone') return row.zone;
  if (groupBy === 'verification_status') return row.verification_status;
  const propName = groupBy.startsWith('property:') ? groupBy.slice(9) : groupBy;
  const val = row.properties[propName];
  if (val === undefined) return '(unset)';
  if (Array.isArray(val)) return val.join(', ') || '(empty)';
  return String(val);
}

/**
 * Runs structured ontology queries (typed property filtering, grouping, sorting)
 * or multi-hop relation traversal over pages readable by `principal`.
 */
export function runOntologyQuery(params: {
  principal: AuthPrincipal;
  index: SearchIndex;
  ontology: Ontology | null;
  input: OntologyQueryInput;
  defaultReviewIntervalDays?: number;
  canReadPage?: (row: {
    pagePath: string;
    workspace: string;
    frontmatter: PageFrontmatter;
  }) => boolean;
}): OntologyQueryResult {
  const {
    principal,
    index,
    ontology,
    input,
    defaultReviewIntervalDays = DEFAULT_REVIEW_INTERVAL_DAYS,
    canReadPage,
  } = params;
  const mode = input.mode ?? 'filter';
  const rowsRaw = index.listIndexedPagesWithFrontmatter(principal.workspaces);

  const allRows: OntologyQueryRow[] = [];
  for (const r of rowsRaw) {
    const fm = parseFrontmatter(r.frontmatter_json);
    if (!fm) continue;
    if (canReadPage && !canReadPage({ pagePath: r.path, workspace: r.workspace, frontmatter: fm })) {
      continue;
    }
    const freshness = evaluatePageFreshness(fm, defaultReviewIntervalDays);
    allRows.push({
      page_path: r.path,
      page_id: fm.id,
      title: fm.title,
      workspace: r.workspace,
      zone: fm.zone ?? inferZoneFromPath(r.path),
      page_type: fm.page_type,
      status: fm.status,
      tags: fm.tags,
      properties: fm.properties,
      relations: fm.relations,
      verification_status: deriveVerificationStatus(freshness, false),
      updated_at: fm.updated_at,
      revision: r.revision,
    });
  }

  const pageTypes = toArray(input.page_type);
  const statuses = toArray(input.status);
  const verStatuses = toArray(input.verification_status);
  const requiredTags = (input.tags ?? []).map((t) => t.toLowerCase());
  const whereClauses = input.where ?? [];

  const matchesFilters = (row: OntologyQueryRow): boolean => {
    if (input.workspace && row.workspace !== input.workspace) return false;
    if (input.zone && row.zone !== input.zone) return false;
    if (pageTypes && pageTypes.length > 0 && !pageTypes.includes(row.page_type)) return false;
    if (statuses && statuses.length > 0 && !statuses.includes(row.status)) return false;
    if (verStatuses && verStatuses.length > 0 && !verStatuses.includes(row.verification_status)) return false;
    if (requiredTags.length > 0) {
      const lower = new Set(row.tags.map((t) => t.toLowerCase()));
      if (!requiredTags.every((t) => lower.has(t))) return false;
    }
    for (const clause of whereClauses) {
      if (!matchesPropertyClause(row.properties, clause)) return false;
    }
    return true;
  };

  if (mode === 'traverse') {
    if (!input.from_page) {
      throw new ValidationError('from_page is required when mode is "traverse".');
    }
    const byPath = new Map(allRows.map((r) => [r.page_path, r]));
    const byId = new Map(allRows.map((r) => [r.page_id, r]));
    const start = resolveRef(input.from_page, byPath, byId);
    if (!start) {
      return {
        mode: 'traverse',
        total: 0,
        items: [],
        edges: [],
        root_page: input.from_page,
        max_hops: Math.min(Math.max(input.max_hops ?? 2, 1), 5),
      };
    }

    const maxHops = Math.min(Math.max(input.max_hops ?? 2, 1), 5);
    const direction = input.direction ?? 'both';
    const relFilter = toArray(input.rel);
    const relSet = relFilter && relFilter.length > 0 ? new Set(relFilter) : null;

    // Build adjacency across readable pages only so traversal never leaks forbidden pages.
    const outgoing = new Map<string, Array<{ to: string; rel: string }>>();
    const incoming = new Map<string, Array<{ from: string; rel: string }>>();
    for (const row of allRows) {
      for (const edge of row.relations) {
        if (relSet && !relSet.has(edge.rel)) continue;
        const target = resolveRef(edge.to, byPath, byId);
        if (!target || target.page_path === row.page_path) continue;
        const outList = outgoing.get(row.page_path) ?? [];
        outList.push({ to: target.page_path, rel: edge.rel });
        outgoing.set(row.page_path, outList);

        const inList = incoming.get(target.page_path) ?? [];
        inList.push({ from: row.page_path, rel: edge.rel });
        incoming.set(target.page_path, inList);
      }
    }

    const visited = new Map<string, number>([[start.page_path, 0]]);
    const queue: Array<{ path: string; hop: number }> = [{ path: start.page_path, hop: 0 }];
    const edgeSeen = new Set<string>();
    const edges: OntologyTraversalEdge[] = [];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.hop >= maxHops) continue;

      if (direction === 'outgoing' || direction === 'both') {
        for (const e of outgoing.get(current.path) ?? []) {
          const key = `${current.path}\u0000${e.to}\u0000${e.rel}`;
          if (!edgeSeen.has(key)) {
            edgeSeen.add(key);
            const inverse = ontology?.relations[e.rel]?.inverse;
            edges.push({ from: current.path, to: e.to, rel: e.rel, ...(inverse ? { inverse } : {}) });
          }
          if (!visited.has(e.to)) {
            visited.set(e.to, current.hop + 1);
            queue.push({ path: e.to, hop: current.hop + 1 });
          }
        }
      }
      if (direction === 'incoming' || direction === 'both') {
        for (const e of incoming.get(current.path) ?? []) {
          const key = `${e.from}\u0000${current.path}\u0000${e.rel}`;
          if (!edgeSeen.has(key)) {
            edgeSeen.add(key);
            const inverse = ontology?.relations[e.rel]?.inverse;
            edges.push({ from: e.from, to: current.path, rel: e.rel, ...(inverse ? { inverse } : {}) });
          }
          if (!visited.has(e.from)) {
            visited.set(e.from, current.hop + 1);
            queue.push({ path: e.from, hop: current.hop + 1 });
          }
        }
      }
    }

    const items: OntologyQueryRow[] = [];
    for (const [p, hop] of visited) {
      const row = byPath.get(p);
      if (!row) continue;
      if (hop > 0 && !matchesFilters(row)) continue;
      items.push({ ...row, hop });
    }
    items.sort((a, b) => (a.hop ?? 0) - (b.hop ?? 0) || a.title.localeCompare(b.title));

    return {
      mode: 'traverse',
      total: items.length,
      items,
      edges,
      root_page: start.page_path,
      max_hops: maxHops,
    };
  }

  // mode: 'filter'
  const matched = allRows.filter(matchesFilters);
  const sortBy = input.sort_by ?? 'updated_at';
  const dir = input.sort_dir === 'asc' ? 1 : -1;
  matched.sort((a, b) => {
    if (sortBy === 'title') return dir * a.title.localeCompare(b.title);
    if (sortBy === 'page_type') return dir * a.page_type.localeCompare(b.page_type);
    if (sortBy === 'status') return dir * a.status.localeCompare(b.status);
    if (sortBy.startsWith('property:')) {
      const prop = sortBy.slice(9);
      const av = a.properties[prop];
      const bv = b.properties[prop];
      if (av === undefined && bv === undefined) return 0;
      if (av === undefined) return 1;
      if (bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return dir * (av - bv);
      return dir * String(av).localeCompare(String(bv));
    }
    return dir * a.updated_at.localeCompare(b.updated_at);
  });

  let groups: Record<string, number> | undefined;
  if (input.group_by) {
    groups = {};
    for (const row of matched) {
      const k = bucketKey(row, input.group_by);
      groups[k] = (groups[k] ?? 0) + 1;
    }
  }

  const offset = Math.max(input.offset ?? 0, 0);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  return {
    mode: 'filter',
    total: matched.length,
    items: matched.slice(offset, offset + limit),
    ...(groups ? { groups } : {}),
  };
}
