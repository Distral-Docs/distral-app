import { matchAtxHeadingText, type Ontology, type OntologyRelation, type OntologyType, type PageFrontmatter, type PageType, type PropertyDefinition, type PropertyValue } from '@distral/shared';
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

export interface ExtensionPageTemplate {
  id: string;
  extension_id: string;
  name: string;
  title: string;
  description?: string;
  page_type: PageType;
  markdown: string;
}

function extensionAppliesToWorkspace(ext: ActiveExtension, workspace?: string): boolean {
  if (!workspace) return true;
  return ext.workspaces.includes('*') || ext.workspaces.includes(workspace);
}

/**
 * Merges declarative `contributes.ontology` additions from enabled extensions onto
 * the workspace ontology. Strictly additive: workspace-defined properties, relations,
 * `required_properties`, `required_sections`, and `additional_properties` are never
 * overwritten or weakened by an extension.
 */
export function mergeOntologyContributions(
  base: Ontology | null,
  extensions: readonly ActiveExtension[],
  workspace?: string,
): Ontology | null {
  const contributing = extensions.filter(
    (ext) => ext.manifest.contributes.ontology && extensionAppliesToWorkspace(ext, workspace),
  );
  if (contributing.length === 0) return base;

  const types: Partial<Record<PageType, OntologyType>> = {};
  if (base) {
    for (const [typeKey, def] of Object.entries(base.types) as Array<[PageType, OntologyType]>) {
      types[typeKey] = {
        ...def,
        properties: { ...def.properties },
        required_properties: [...def.required_properties],
        required_sections: [...def.required_sections],
      };
    }
  }
  const relations: Record<string, OntologyRelation> = base ? { ...base.relations } : {};

  for (const ext of contributing) {
    const contrib = ext.manifest.contributes.ontology;
    if (!contrib) continue;

    for (const [typeKey, extType] of Object.entries(contrib.types ?? {}) as Array<[PageType, OntologyType]>) {
      const existing = types[typeKey];
      if (!existing) {
        types[typeKey] = {
          description: extType.description,
          properties: { ...extType.properties },
          // Additive only: do not force new required constraints from extensions onto existing pages.
          required_properties: [],
          additional_properties: true,
          required_sections: [],
        };
      } else {
        for (const [propName, propDef] of Object.entries(extType.properties ?? {})) {
          if (!(propName in existing.properties)) {
            existing.properties[propName] = propDef;
          }
        }
      }
    }

    for (const [relName, relDef] of Object.entries(contrib.relations ?? {})) {
      if (!(relName in relations)) {
        relations[relName] = relDef;
      }
    }
  }

  return {
    version: base?.version ?? 1,
    enforcement: base?.enforcement ?? 'reject',
    types,
    relations,
  };
}

/** Collects declarative page templates from enabled extensions. */
export function collectExtensionTemplates(
  extensions: readonly ActiveExtension[],
  workspace?: string,
): ExtensionPageTemplate[] {
  const out: ExtensionPageTemplate[] = [];
  for (const ext of extensions) {
    if (!extensionAppliesToWorkspace(ext, workspace)) continue;
    for (const tpl of ext.manifest.contributes.templates ?? []) {
      out.push({
        id: `ext:${ext.id}:${tpl.name}`,
        extension_id: ext.id,
        name: tpl.name,
        title: tpl.title,
        ...(tpl.description ? { description: tpl.description } : {}),
        page_type: tpl.page_type,
        markdown: tpl.markdown,
      });
    }
  }
  return out;
}

/** Fills `{{title}}` and `{{date}}` placeholders in a declarative extension template. */
export function renderExtensionTemplate(
  markdown: string,
  vars: { title: string; date?: string },
): string {
  const date = vars.date ?? new Date().toISOString().slice(0, 10);
  return markdown.replaceAll('{{title}}', vars.title).replaceAll('{{date}}', date);
}
