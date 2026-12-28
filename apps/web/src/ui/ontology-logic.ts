/**
 * Turns the wiki's ontology (_schema/ontology.yaml) into editor fields:
 * which typed properties a page type has, which relations it may start,
 * what each relation may point at, and how typed input becomes stored values.
 * The server stays the judge; these helpers only shape the form and give
 * instant hints while the server check is on its way.
 */
import type {
  Ontology,
  OntologyIssue,
  OntologyRelation,
  PropertyDefinition,
  PropertyValue,
} from '../api';

export interface PropertyField {
  name: string;
  def: PropertyDefinition;
  required: boolean;
}

export interface TypedRelationDraft {
  rel: string;
  to: string;
}

/** Declared properties for a page type, required ones first, then by name. */
export function propertyFieldsFor(ontology: Ontology | null, pageType: string): PropertyField[] {
  const typeDef = ontology?.types[pageType];
  if (!typeDef) return [];
  const required = new Set(typeDef.required_properties ?? []);
  return Object.entries(typeDef.properties ?? {})
    .map(([name, def]) => ({ name, def, required: required.has(name) }))
    .sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name));
}

/** Whether a page has anything to fill in or fix here. Simple mode leaves the whole part out otherwise. */
export function usesTypedFields(
  ontology: Ontology | null,
  pageType: string,
  page: { properties: Record<string, PropertyValue>; relations: readonly unknown[]; issues: readonly unknown[] },
): boolean {
  if (!ontology) return false;
  return (
    propertyFieldsFor(ontology, pageType).length > 0 ||
    (ontology.types[pageType]?.required_sections ?? []).length > 0 ||
    Object.keys(page.properties).length > 0 ||
    page.relations.length > 0 ||
    page.issues.length > 0
  );
}

/** Properties on the page that the type doesn't declare. */
export function undeclaredProperties(
  ontology: Ontology | null,
  pageType: string,
  properties: Record<string, PropertyValue>,
): string[] {
  const declared = ontology?.types[pageType]?.properties ?? {};
  return Object.keys(properties).filter((name) => !(name in declared));
}

function allows(list: string[] | undefined, type: string): boolean {
  const l = list ?? ['*'];
  return l.includes('*') || l.includes(type);
}

/** Relations a page of this type may start, with their definitions. */
export function relationsFrom(
  ontology: Ontology | null,
  pageType: string,
): Array<{ name: string; def: OntologyRelation }> {
  if (!ontology) return [];
  return Object.entries(ontology.relations)
    .filter(([, def]) => allows(def.from, pageType))
    .map(([name, def]) => ({ name, def }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether a page of `targetType` may be the target of `rel`. */
export function targetAllowed(ontology: Ontology | null, rel: string, targetType: string): boolean {
  const def = ontology?.relations[rel];
  if (!def) return true;
  return allows(def.to, targetType);
}

/** Human words for a relation name: depends_on -> "depends on". */
export function humanizeName(name: string): string {
  return name.replace(/_/g, ' ');
}

/** Turns what was typed into the stored value; undefined means "leave it out". */
export function parsePropertyInput(def: PropertyDefinition, raw: string | boolean): PropertyValue | undefined {
  if (def.type === 'boolean') return typeof raw === 'boolean' ? raw : raw === 'true';
  const text = String(raw);
  if (def.type === 'string_list') {
    const items = text
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return items.length ? items : undefined;
  }
  if (!text.trim()) return undefined;
  if (def.type === 'number') {
    const n = Number(text);
    return Number.isFinite(n) ? n : text; // keep bad input so the check can name it
  }
  return text.trim();
}

/** The text a field shows for a stored value. */
export function formatPropertyValue(value: PropertyValue | undefined): string {
  if (value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Instant check of one value, matching the server's wording; null when fine. */
export function quickCheckProperty(
  field: PropertyField,
  value: PropertyValue | undefined,
  pageExists: (ref: string) => boolean,
): string | null {
  if (value === undefined) return field.required ? 'Required for this page type.' : null;
  const { def } = field;
  switch (def.type) {
    case 'number':
      return typeof value === 'number' ? null : 'Must be a number.';
    case 'date':
      return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value))
        ? null
        : 'Must be a date like 2026-12-15.';
    case 'enum':
      return typeof value === 'string' && (def.values ?? []).includes(value)
        ? null
        : `Must be one of: ${(def.values ?? []).join(', ')}.`;
    case 'page_ref':
      return typeof value === 'string' && pageExists(value) ? null : 'Pick an existing page.';
    default:
      return null;
  }
}

/** Groups server issues by the field they belong to. */
export function issuesByField(issues: OntologyIssue[]): Map<string, OntologyIssue[]> {
  const out = new Map<string, OntologyIssue[]>();
  for (const issue of issues) {
    const list = out.get(issue.field) ?? [];
    list.push(issue);
    out.set(issue.field, list);
  }
  return out;
}

/** Issues about relation row i: its rel, its target or the row as a whole. */
export function relationIssues(map: Map<string, OntologyIssue[]>, i: number): OntologyIssue[] {
  return [
    ...(map.get(`relations[${i}]`) ?? []),
    ...(map.get(`relations[${i}].rel`) ?? []),
    ...(map.get(`relations[${i}].to`) ?? []),
  ];
}

/** Required headings for the type, each marked present or missing in the body. */
export function requiredSectionStatus(
  ontology: Ontology | null,
  pageType: string,
  markdown: string,
): Array<{ heading: string; present: boolean }> {
  const required = ontology?.types[pageType]?.required_sections ?? [];
  if (required.length === 0) return [];
  const headings = new Set<string>();
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (m) headings.add(m[1]!.trim().toLowerCase());
  }
  return required.map((heading) => ({ heading, present: headings.has(heading.trim().toLowerCase()) }));
}

/** Appends missing required headings to the body, as empty sections. */
export function addMissingSections(markdown: string, missing: string[]): string {
  if (missing.length === 0) return markdown;
  const trimmed = markdown.replace(/\s+$/, '');
  const added = missing.map((h) => `## ${h}\n\n`).join('');
  return `${trimmed}${trimmed ? '\n\n' : ''}${added}`;
}

/** Drops relation rows that are still blank, and exact duplicates. */
export function cleanRelations(rows: TypedRelationDraft[]): TypedRelationDraft[] {
  const seen = new Set<string>();
  const out: TypedRelationDraft[] = [];
  for (const row of rows) {
    const rel = row.rel.trim();
    const to = row.to.trim();
    if (!rel || !to) continue;
    const key = `${rel}\u0000${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ rel, to });
  }
  return out;
}

/** How many rows of each relation there are, against its max. */
export function relationsOverMax(ontology: Ontology | null, rows: TypedRelationDraft[]): string[] {
  if (!ontology) return [];
  const counts = new Map<string, number>();
  for (const r of rows) if (r.rel) counts.set(r.rel, (counts.get(r.rel) ?? 0) + 1);
  const over: string[] = [];
  for (const [rel, n] of counts) {
    const max = ontology.relations[rel]?.max;
    if (max !== undefined && n > max) over.push(rel);
  }
  return over;
}
