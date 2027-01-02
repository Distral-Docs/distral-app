import { z } from 'zod';
import {
  deriveVerificationStatus,
  evaluatePageFreshness,
  NotFoundError,
  normalizeWikiPath,
  PageFrontmatterSchema,
  PageStatusSchema,
  PageTypeSchema,
  PropertyValueSchema,
  ValidationError,
  type PageFrontmatter,
  type PropertyValue,
  type VerificationStatus,
} from '@distral/shared';

const oneOrMore = <T extends z.ZodType>(item: T) => z.union([item, z.array(item).max(20)]);
const Name = z.string().min(1).max(100);

/** What `POST /api/ontology/query` and the `query_ontology` tool take. */
export const OntologyQuerySchema = z.object({
  mode: z
    .enum(['filter', 'traverse'])
    .default('filter')
    .describe('filter lists matching pages; traverse follows typed relations from from_page'),
  workspace: z.string().min(1).optional().describe('Only this workspace'),
  page_type: oneOrMore(PageTypeSchema).optional(),
  status: oneOrMore(PageStatusSchema).optional(),
  tags: z.array(z.string().min(1)).max(20).optional().describe('Pages must carry all of these tags'),
  verification_status: oneOrMore(z.enum(['verified', 'expired', 'unverified'])).optional(),
  where: z
    .array(
      z.object({
        property: Name,
        op: z.enum(['eq', 'neq', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists']),
        value: PropertyValueSchema.optional(),
      }),
    )
    .max(25)
    .optional()
    .describe('Conditions on typed properties; a page must meet all of them. Dates compare as YYYY-MM-DD'),
  group_by: Name.optional().describe('Count matches by page_type, status, workspace, verification_status or property:<name>'),
  sort_by: Name.optional().describe('title, updated_at, page_type, status or property:<name> (default updated_at)'),
  sort_dir: z.enum(['asc', 'desc']).optional().describe('Default desc'),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
  from_page: z.string().min(1).optional().describe('traverse: path or id of the page to start from'),
  rel: oneOrMore(Name).optional().describe('traverse: only these relations'),
  direction: z.enum(['outgoing', 'incoming', 'both']).default('both').describe('traverse: which way to follow relations'),
  max_hops: z.number().int().min(1).max(5).default(2).describe('traverse: how many relations away to go'),
});
export type OntologyQueryInput = z.infer<typeof OntologyQuerySchema>;
type Clause = NonNullable<OntologyQueryInput['where']>[number];

export interface OntologyQueryRow {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  page_type: PageFrontmatter['page_type'];
  status: PageFrontmatter['status'];
  tags: string[];
  properties: Record<string, PropertyValue>;
  relations: Array<{ rel: string; to: string }>;
  verification_status: VerificationStatus;
  updated_at: string;
  revision: string;
  /** How many relations away from from_page, when traversing. */
  hop?: number;
}

export interface OntologyQueryResult {
  mode: 'filter' | 'traverse';
  /** Every match, also those past `limit`. */
  total: number;
  items: OntologyQueryRow[];
  groups?: Array<{ value: string; count: number }>;
  /** The relations followed, when traversing. */
  edges?: Array<{ from: string; to: string; rel: string }>;
}

/** A page as the search index lists it. */
export interface IndexedPage {
  path: string;
  page_id: string;
  workspace: string;
  revision: string;
  frontmatter_json: string;
}

/** Answers a query over `pages`, which must be only pages the caller may read. */
export function runOntologyQuery(params: {
  pages: readonly IndexedPage[];
  input: OntologyQueryInput;
  reviewIntervalDays: number;
}): OntologyQueryResult {
  const { input } = params;
  const rows = params.pages.flatMap((page) => toRow(page, params.reviewIntervalDays) ?? []);
  const matches = matcher(input);
  const page = (found: OntologyQueryRow[]) => found.slice(input.offset, input.offset + input.limit);

  if (input.mode === 'traverse') {
    const { reached, edges } = traverse(rows, input);
    const found = reached.filter((row) => row.hop === 0 || matches(row));
    return { mode: 'traverse', total: found.length, items: page(found), edges };
  }

  const found = rows.filter(matches).sort(sorter(input));
  const groups = input.group_by ? countBy(found, input.group_by) : undefined;
  return { mode: 'filter', total: found.length, items: page(found), ...(groups ? { groups } : {}) };
}

function toRow(page: IndexedPage, reviewIntervalDays: number): OntologyQueryRow | null {
  const parsed = PageFrontmatterSchema.safeParse(JSON.parse(page.frontmatter_json));
  if (!parsed.success) return null;
  const fm = parsed.data;
  return {
    page_path: page.path,
    page_id: fm.id,
    title: fm.title,
    workspace: page.workspace,
    page_type: fm.page_type,
    status: fm.status,
    tags: fm.tags,
    properties: fm.properties,
    relations: fm.relations,
    verification_status: deriveVerificationStatus(evaluatePageFreshness(fm, reviewIntervalDays)),
    updated_at: fm.updated_at,
    revision: page.revision,
  };
}

function matcher(input: OntologyQueryInput): (row: OntologyQueryRow) => boolean {
  const allows = <T,>(wanted: T | T[] | undefined, value: T) => wanted === undefined || [wanted].flat().includes(value);
  const tags = (input.tags ?? []).map((t) => t.toLowerCase());
  return (row) =>
    (!input.workspace || row.workspace === input.workspace) &&
    allows(input.page_type, row.page_type) &&
    allows(input.status, row.status) &&
    allows<string>(input.verification_status, row.verification_status) &&
    tags.every((t) => row.tags.some((own) => own.toLowerCase() === t)) &&
    (input.where ?? []).every((clause) => meets(row.properties, clause));
}

function meets(properties: Record<string, PropertyValue>, clause: Clause): boolean {
  const value = Object.hasOwn(properties, clause.property) ? properties[clause.property] : undefined;
  if (clause.op === 'exists') return (value !== undefined) === (clause.value !== false);
  if (clause.value === undefined) throw new ValidationError(`The condition on "${clause.property}" needs a value.`);
  // Typed as text by a form or an assistant, a number or yes/no still means the same value.
  const wanted = [clause.value].flat().map(String);
  const own = value === undefined ? [] : [value].flat().map(String);
  switch (clause.op) {
    case 'eq':
      return value !== undefined && own.length === wanted.length && own.every((v, i) => v === wanted[i]);
    case 'neq':
      return !meets(properties, { ...clause, op: 'eq' });
    case 'in':
      return own.some((v) => wanted.includes(v));
    case 'contains':
      return wanted.every((w) => own.some((v) => v.toLowerCase().includes(w.toLowerCase())));
    default: {
      if (value === undefined) return false;
      const order = compareValues(value, clause.value);
      return clause.op === 'gt' ? order > 0 : clause.op === 'gte' ? order >= 0 : clause.op === 'lt' ? order < 0 : order <= 0;
    }
  }
}

/** Numbers by size, everything else as text, which puts ISO dates in order too. */
function compareValues(a: PropertyValue, b: PropertyValue): number {
  const [x, y] = [Number(a), Number(b)];
  if (String(a).trim() && String(b).trim() && !Number.isNaN(x) && !Number.isNaN(y)) return x - y;
  return String(a).localeCompare(String(b));
}

function fieldOf(row: OntologyQueryRow, name: string): PropertyValue | undefined {
  switch (name) {
    case 'title':
    case 'updated_at':
    case 'page_type':
    case 'status':
    case 'workspace':
    case 'verification_status':
      return row[name];
    default: {
      if (!name.startsWith('property:')) {
        throw new ValidationError(`"${name}" isn't a field to sort or group by. For a typed property, write property:${name}.`);
      }
      const property = name.slice('property:'.length);
      return Object.hasOwn(row.properties, property) ? row.properties[property] : undefined;
    }
  }
}

function sorter(input: OntologyQueryInput): (a: OntologyQueryRow, b: OntologyQueryRow) => number {
  const by = input.sort_by ?? 'updated_at';
  const sign = input.sort_dir === 'asc' ? 1 : -1;
  return (a, b) => {
    const [x, y] = [fieldOf(a, by), fieldOf(b, by)];
    // Pages without the property come last, whichever way the rest is sorted.
    const order = x === undefined || y === undefined ? Number(x === undefined) - Number(y === undefined) : sign * compareValues(x, y);
    return order || a.page_path.localeCompare(b.page_path);
  };
}

function countBy(rows: OntologyQueryRow[], field: string): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = fieldOf(row, field);
    const values = value === undefined ? ['(not set)'] : [value].flat().map(String);
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Breadth-first from one page. Relations to pages that aren't in `rows` are not followed or named. */
function traverse(rows: OntologyQueryRow[], input: OntologyQueryInput) {
  if (!input.from_page) throw new ValidationError('from_page is required when mode is "traverse".');
  const byRef = new Map(rows.flatMap((r) => [[r.page_path, r] as const, [r.page_id, r] as const]));
  const find = (ref: string): OntologyQueryRow | undefined => {
    if (byRef.has(ref)) return byRef.get(ref);
    try {
      return byRef.get(normalizeWikiPath(ref));
    } catch {
      return undefined;
    }
  };
  const start = find(input.from_page);
  if (!start) throw new NotFoundError(`There is no page here, or you can't read it: ${input.from_page}`);

  const rels = input.rel === undefined ? null : new Set([input.rel].flat());
  const edgesAt = new Map<OntologyQueryRow, Array<{ from: OntologyQueryRow; to: OntologyQueryRow; rel: string }>>();
  for (const from of rows) {
    for (const { rel, to: ref } of from.relations) {
      const to = rels && !rels.has(rel) ? undefined : find(ref);
      if (!to || to === from) continue;
      const edge = { from, to, rel };
      if (input.direction !== 'incoming') edgesAt.set(from, [...(edgesAt.get(from) ?? []), edge]);
      if (input.direction !== 'outgoing') edgesAt.set(to, [...(edgesAt.get(to) ?? []), edge]);
    }
  }

  const hops = new Map([[start, 0]]);
  const followed = new Set<{ from: OntologyQueryRow; to: OntologyQueryRow; rel: string }>();
  for (const [row, hop] of hops) {
    if (hop === input.max_hops) continue;
    for (const edge of edgesAt.get(row) ?? []) {
      followed.add(edge);
      const next = edge.from === row ? edge.to : edge.from;
      if (!hops.has(next)) hops.set(next, hop + 1);
    }
  }
  return {
    reached: [...hops].map(([row, hop]) => ({ ...row, hop })),
    edges: [...followed].map(({ from, to, rel }) => ({ from: from.page_path, to: to.page_path, rel })),
  };
}
