import { matchAtxHeadingText, type Ontology, type OntologyType, type PageFrontmatter, type PageType, type PropertyDefinition, type PropertyValue } from '@distral/shared';

import type { ActiveExtension } from './extension-registry.js';

/**
 * Checks a page against _schema/ontology.yaml before it is written.
 *
 * The ontology is the shared vocabulary between people, chatbots and coding agents:
 * which page types exist, which typed properties each carries, and which named
 * relations may connect them. Issues are returned with the allowed values, so an
 * agent that gets one wrong can correct its next call without a human in the loop.
 */

export interface OntologyIssue {
  /** Where the problem is, e.g. properties.decided_on, relations[1].to, sections. */
  field: string;
  code:
    | 'UNKNOWN_PROPERTY'
    | 'MISSING_PROPERTY'
    | 'WRONG_PROPERTY_TYPE'
    | 'UNKNOWN_RELATION'
    | 'RELATION_NOT_ALLOWED_FROM_TYPE'
    | 'RELATION_TARGET_MISSING'
    | 'RELATION_TARGET_WRONG_TYPE'
    | 'RELATION_TO_SELF'
    | 'TOO_MANY_RELATIONS'
    | 'MISSING_SECTION'
    | 'NO_ONTOLOGY';
  message: string;
  /** Values that would have been accepted, where there is a short list. */
  allowed?: string[];
}

export interface RelationTarget {
  path: string;
  page_type: PageType;
}

export type ResolveRelationTarget = (ref: string) => RelationTarget | null;

const DATE_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

function checkPropertyValue(def: PropertyDefinition, value: PropertyValue, resolve: ResolveRelationTarget): string | null {
  switch (def.type) {
    case 'string':
      return typeof value === 'string' ? null : 'must be text';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'date':
      return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value))
        ? null
        : 'must be a date like 2026-12-15';
    case 'enum':
      return typeof value === 'string' && (def.values ?? []).includes(value)
        ? null
        : `must be one of: ${(def.values ?? []).join(', ')}`;
    case 'string_list':
      return Array.isArray(value) ? null : 'must be a list of text values';
    case 'page_ref':
      if (typeof value !== 'string') return 'must be a page path or page id';
      return resolve(value) ? null : `points to "${value}", which is not a page`;
    default:
      return null;
  }
}

function typeAllowed(list: Array<PageType | '*'>, type: PageType): boolean {
  return list.includes('*') || list.includes(type);
}

/** Headings in a Markdown body, lowercased, ignoring fenced code. */
export function markdownHeadings(body: string): Set<string> {
  const out = new Set<string>();
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const text = matchAtxHeadingText(line);
    if (text !== null) out.add(text.trim().toLowerCase());
  }
  return out;
}

export function validateAgainstOntology(params: {
  ontology: Ontology;
  frontmatter: Pick<PageFrontmatter, 'page_type' | 'properties' | 'relations'>;
  body: string;
  pagePath: string;
  pageId: string;
  resolveTarget: ResolveRelationTarget;
}): OntologyIssue[] {
  const { ontology, frontmatter, body, resolveTarget } = params;
  const issues: OntologyIssue[] = [];
  const pageType = frontmatter.page_type;
  const typeDef = ontology.types[pageType];
  const declared = typeDef?.properties ?? {};

  for (const [name, value] of Object.entries(frontmatter.properties ?? {})) {
    const def = declared[name];
    if (!def) {
      if (typeDef && typeDef.additional_properties === false) {
        issues.push({
          field: `properties.${name}`,
          code: 'UNKNOWN_PROPERTY',
          message: `"${pageType}" pages do not have a "${name}" property`,
          allowed: Object.keys(declared),
        });
      }
      continue;
    }
    const problem = checkPropertyValue(def, value, resolveTarget);
    if (problem) {
      issues.push({
        field: `properties.${name}`,
        code: 'WRONG_PROPERTY_TYPE',
        message: `"${name}" ${problem}`,
        ...(def.type === 'enum' ? { allowed: def.values ?? [] } : {}),
      });
    }
  }

  for (const name of typeDef?.required_properties ?? []) {
    if (!(name in (frontmatter.properties ?? {}))) {
      issues.push({
        field: `properties.${name}`,
        code: 'MISSING_PROPERTY',
        message: `"${pageType}" pages need a "${name}" property`,
      });
    }
  }

  const counts = new Map<string, number>();
  (frontmatter.relations ?? []).forEach((edge, i) => {
    const field = `relations[${i}]`;
    const relDef = ontology.relations[edge.rel];
    if (!relDef) {
      issues.push({
        field: `${field}.rel`,
        code: 'UNKNOWN_RELATION',
        message: `There is no "${edge.rel}" relation in the ontology`,
        allowed: Object.keys(ontology.relations),
      });
      return;
    }
    counts.set(edge.rel, (counts.get(edge.rel) ?? 0) + 1);
    if (!typeAllowed(relDef.from, pageType)) {
      issues.push({
        field: `${field}.rel`,
        code: 'RELATION_NOT_ALLOWED_FROM_TYPE',
        message: `"${edge.rel}" cannot start from a "${pageType}" page`,
        allowed: relDef.from,
      });
    }
    const target = resolveTarget(edge.to);
    if (!target) {
      issues.push({
        field: `${field}.to`,
        code: 'RELATION_TARGET_MISSING',
        message: `"${edge.to}" is not an existing page path or page id`,
      });
      return;
    }
    if (target.path === params.pagePath) {
      issues.push({ field: `${field}.to`, code: 'RELATION_TO_SELF', message: 'A page cannot relate to itself' });
      return;
    }
    if (!typeAllowed(relDef.to, target.page_type)) {
      issues.push({
        field: `${field}.to`,
        code: 'RELATION_TARGET_WRONG_TYPE',
        message: `"${edge.rel}" cannot point to a "${target.page_type}" page (${target.path})`,
        allowed: relDef.to,
      });
    }
  });
  for (const [rel, n] of counts) {
    const max = ontology.relations[rel]?.max;
    if (max !== undefined && n > max) {
      issues.push({
        field: 'relations',
        code: 'TOO_MANY_RELATIONS',
        message: `A page can have at most ${max} "${rel}" relation${max === 1 ? '' : 's'}; this one has ${n}`,
      });
    }
  }

  const required = typeDef?.required_sections ?? [];
  if (required.length > 0) {
    const headings = markdownHeadings(body);
    const missing = required.filter((h) => !headings.has(h.trim().toLowerCase()));
    if (missing.length > 0) {
      issues.push({
        field: 'content_markdown',
        code: 'MISSING_SECTION',
        message: `"${pageType}" pages need these headings: ${missing.join(', ')}`,
        allowed: required,
      });
    }
  }

  return issues;
}

/** A short description of the ontology an agent can read before writing. */
export function describeOntology(ontology: Ontology): string {
  const lines: string[] = [];
  for (const [type, def] of Object.entries(ontology.types)) {
    const props = Object.entries(def.properties)
      .map(([n, p]) => `${n}${def.required_properties.includes(n) ? '*' : ''}:${p.type === 'enum' ? (p.values ?? []).join('|') : p.type}`)
      .join(', ');
    const secs = def.required_sections.length ? ` sections: ${def.required_sections.join(', ')}` : '';
    lines.push(`${type}${props ? ` { ${props} }` : ''}${secs}`);
  }
  for (const [rel, def] of Object.entries(ontology.relations)) {
    lines.push(`${rel}: ${def.from.join('|')} -> ${def.to.join('|')}${def.max ? ` (max ${def.max})` : ''}`);
  }
  return lines.join('\n');
}

/**
 * The ontology with what the extensions switched on for a space add to it. They only add: a
 * property or relation the workspace already has stays as it is, and nothing becomes required.
 * A wiki with no ontology of its own gets warnings, not refusals, because its pages were written
 * without one.
 */
export function mergeOntologyContributions(base: Ontology | null, extensions: readonly ActiveExtension[]): Ontology | null {
  const contributions = extensions.flatMap((ext) => ext.manifest.contributes.ontology ?? []);
  if (!contributions.length) return base;
  const types: Ontology['types'] = { ...base?.types };
  const relations: Ontology['relations'] = { ...base?.relations };
  for (const added of contributions) {
    for (const [name, type] of Object.entries(added.types) as Array<[PageType, OntologyType]>) {
      const known = types[name];
      types[name] = known
        ? { ...known, properties: { ...type.properties, ...known.properties } }
        : { ...type, additional_properties: true, required_properties: [], required_sections: [] };
    }
    for (const [name, relation] of Object.entries(added.relations)) relations[name] ??= relation;
  }
  return { version: base?.version ?? 1, enforcement: base?.enforcement ?? 'warn', types, relations };
}

/** A page template an extension adds, as the editor and assistants get it. */
export interface ExtensionPageTemplate {
  id: string;
  extension_id: string;
  title: string;
  description?: string;
  page_type: PageType;
  /** Spaces the extension is switched on for; `*` is every space. */
  workspaces: string[];
  /** The page body. `{{title}}` and `{{date}}` are filled in when a page is made from it. */
  markdown: string;
}

export function extensionTemplates(extensions: readonly ActiveExtension[]): ExtensionPageTemplate[] {
  return extensions.flatMap((ext) =>
    ext.manifest.contributes.templates.map(({ name, ...template }) => ({
      id: `${ext.id}/${name}`,
      extension_id: ext.id,
      workspaces: ext.workspaces,
      ...template,
    })),
  );
}
