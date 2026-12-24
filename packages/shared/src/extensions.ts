/**
 * The Distral extension API, version 1.
 *
 * An extension adds to Distral without changing its code. It is described by a
 * manifest (`distral-extension.json`) that says what it contributes and which
 * permissions it needs. Extensions never run inside the Distral server:
 *
 * - Declarative contributions (page templates, ontology types and relations,
 *   MCP prompts) are plain data that Distral validates and applies.
 * - Code contributions (MCP tools, importers, event handlers, editor blocks)
 *   live in the extension's own web service, its `runtime`. Distral calls it
 *   over HTTPS with signed requests, and editor blocks render in a sandboxed
 *   iframe. A broken or hostile extension can only see what an admin granted.
 *
 * This file is the contract: the manifest schema, the permission model, the
 * event catalog and the request and response shapes of every runtime call.
 * Everything here is versioned by `EXTENSION_API_VERSION`; a breaking change
 * means a new version, and the server keeps accepting the old one.
 */
import { z } from 'zod';
import { OntologyRelationSchema, OntologyTypeSchema, PageTypeSchema } from './schemas.js';

/** The manifest's `api_version`. Bumped only for breaking changes. */
export const EXTENSION_API_VERSION = 'distral.extension/v1' as const;
/** Every API version this build understands, oldest first. */
export const SUPPORTED_EXTENSION_API_VERSIONS = [EXTENSION_API_VERSION] as const;
/** The file name a manifest is read from, in a folder or at a runtime's base URL. */
export const EXTENSION_MANIFEST_FILE = 'distral-extension.json';

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/**
 * Extension ids are lower-case, dot-separated names such as `acme.slack-notify`.
 * The first part is the publisher. `distral.` is reserved for official extensions.
 */
const EXTENSION_ID_RE = /^[a-z][a-z0-9-]{0,39}(\.[a-z][a-z0-9-]{0,39}){1,3}$/;
export const RESERVED_EXTENSION_PUBLISHERS = ['distral'] as const;

export const ExtensionIdSchema = z
  .string()
  .max(120)
  .regex(EXTENSION_ID_RE, 'Extension ids look like publisher.name, e.g. acme.slack-notify (lower case, digits and dashes)');
export type ExtensionId = z.infer<typeof ExtensionIdSchema>;

/** Plain semantic version, with an optional pre-release such as 1.2.0-beta.1. */
const SEMVER_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(-[0-9A-Za-z.-]{1,40})?$/;
export const SemverSchema = z.string().regex(SEMVER_RE, 'Use a version like 1.0.0');

/** Names inside an extension: tools, templates, importers, blocks. */
const LOCAL_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/;
const LocalNameSchema = z.string().regex(LOCAL_NAME_RE, 'Names are lower_snake_case, up to 40 characters');

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/**
 * What an extension may do or see. An admin grants these when enabling it, and
 * can enable it with fewer than it asks for: contributions whose permission was
 * not granted stay off.
 */
export const EXTENSION_PERMISSIONS = {
  'pages:read': 'Read pages and their history in the workspaces it is enabled for',
  'pages:propose': 'Suggest page changes, which wait for a person to approve them',
  'pages:write': 'Create and change pages directly, recorded in Git and the audit log',
  'events:metadata': 'Be told when pages, proposals and comments change (titles, paths and who changed them)',
  'events:content': 'Receive the Markdown of changed pages with each event',
  'import:files': 'Receive files that people choose to import with it',
} as const;
export type ExtensionPermission = keyof typeof EXTENSION_PERMISSIONS;
export const ExtensionPermissionSchema = z.enum(
  Object.keys(EXTENSION_PERMISSIONS) as [ExtensionPermission, ...ExtensionPermission[]],
);

/** Permissions that let an extension change knowledge, shown with a warning. */
export const WRITE_PERMISSIONS: readonly ExtensionPermission[] = ['pages:propose', 'pages:write'];

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

function isAllowedRuntimeUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash) return false;
  if (url.protocol === 'https:') return true;
  // Plain HTTP only for an extension on the same machine, which is how you develop one.
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export const ExtensionRuntimeSchema = z.object({
  type: z.literal('http'),
  /**
   * Where the extension's service listens. Every endpoint below is a path under it.
   * HTTPS, or HTTP on localhost while developing. No credentials, query or fragment.
   */
  base_url: z
    .string()
    .max(2048)
    .refine(isAllowedRuntimeUrl, 'base_url must be https:// (or http://localhost while developing), with no query or credentials'),
});
export type ExtensionRuntime = z.infer<typeof ExtensionRuntimeSchema>;

/** A path under the runtime's base URL, such as /tools/word_count. */
const EndpointPathSchema = z
  .string()
  .max(512)
  .regex(/^\/[A-Za-z0-9._~\/-]*$/, 'Endpoints are paths under base_url, starting with /')
  .refine((p) => !p.split('/').includes('..'), 'Endpoints may not contain ..');

// ---------------------------------------------------------------------------
// Contributions
// ---------------------------------------------------------------------------

/** A page template people and agents can start a page from. Declarative. */
export const TemplateContributionSchema = z.object({
  name: LocalNameSchema,
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
  page_type: PageTypeSchema,
  /** The page body. It may use {{title}} and {{date}}, filled in when a page is created. */
  markdown: z.string().min(1).max(64 * 1024),
});
export type TemplateContribution = z.infer<typeof TemplateContributionSchema>;

/**
 * Ontology additions, merged into the workspace's _schema/ontology.yaml view.
 * Additive only: an extension can add properties to a type and add relations,
 * never change or remove ones the workspace or another extension defined.
 */
export const OntologyContributionSchema = z.object({
  types: z.partialRecord(PageTypeSchema, OntologyTypeSchema).default({}),
  relations: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, 'Relation names are lower_snake_case'), OntologyRelationSchema)
    .default({}),
});
export type OntologyContribution = z.infer<typeof OntologyContributionSchema>;

/** An MCP prompt (a reusable instruction an assistant can pick). Declarative. */
export const PromptContributionSchema = z.object({
  name: LocalNameSchema,
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
  arguments: z
    .array(
      z.object({
        name: LocalNameSchema,
        description: z.string().max(280).optional(),
        required: z.boolean().default(false),
      }),
    )
    .max(10)
    .default([]),
  /** The prompt text. {{argument_name}} is replaced with the argument's value. */
  text: z.string().min(1).max(16 * 1024),
});
export type PromptContribution = z.infer<typeof PromptContributionSchema>;

/** JSON Schema for a tool's input. Only an object at the top, as MCP requires. */
export const ToolInputSchemaSchema = z
  .object({ type: z.literal('object') })
  .catchall(z.unknown())
  .refine((s) => JSON.stringify(s).length <= 32 * 1024, 'input_schema is larger than 32 KB');

/** An MCP tool served by the extension's runtime and listed by Distral's MCP server. */
export const McpToolContributionSchema = z.object({
  name: LocalNameSchema,
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(2000),
  input_schema: ToolInputSchemaSchema,
  /** MCP tool hints. A tool is treated as writing unless it says read_only. */
  annotations: z
    .object({
      read_only: z.boolean().default(false),
      destructive: z.boolean().default(false),
      idempotent: z.boolean().default(false),
      /** True when the tool reaches systems outside Distral. */
      open_world: z.boolean().default(true),
    })
    .default({ read_only: false, destructive: false, idempotent: false, open_world: true }),
  endpoint: EndpointPathSchema,
});
export type McpToolContribution = z.infer<typeof McpToolContributionSchema>;

/** Turns files of a given kind into Markdown pages in import triage. */
export const ImporterContributionSchema = z.object({
  name: LocalNameSchema,
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
  /** Lower-case extensions with the dot, such as .docx. */
  file_extensions: z.array(z.string().regex(/^\.[a-z0-9]{1,10}$/, 'File extensions look like .docx')).min(1).max(20),
  /** Largest file it accepts, in bytes. The server's own limit still applies. */
  max_bytes: z.number().int().positive().max(50 * 1024 * 1024).default(10 * 1024 * 1024),
  endpoint: EndpointPathSchema,
});
export type ImporterContribution = z.infer<typeof ImporterContributionSchema>;

export const EXTENSION_EVENT_TYPES = [
  'page.created',
  'page.updated',
  'page.linked',
  'page.moved',
  'page.deleted',
  'page.restored',
  'page.verified',
  'proposal.created',
  'proposal.resolved',
  'comment.created',
  'comment.resolved',
] as const;
export type ExtensionEventType = (typeof EXTENSION_EVENT_TYPES)[number];
export const ExtensionEventTypeSchema = z.enum(EXTENSION_EVENT_TYPES);

/**
 * Receives events. `purpose` tells admins what it is for: a notification
 * (Slack, email), or a sync target that mirrors pages somewhere else.
 */
export const EventHandlerContributionSchema = z.object({
  name: LocalNameSchema,
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
  purpose: z.enum(['notify', 'sync', 'automation']),
  events: z.array(ExtensionEventTypeSchema).min(1),
  /** Ask for page Markdown in page events. Needs events:content. */
  include_content: z.boolean().default(false),
  endpoint: EndpointPathSchema,
});
export type EventHandlerContribution = z.infer<typeof EventHandlerContributionSchema>;

/**
 * A custom editor block. Pages store it as a fenced code block whose info string
 * is `ext:<extension id>/<block name>`, so a page stays plain Markdown and reads
 * fine anywhere. The web editor renders it in a sandboxed iframe loaded from the
 * runtime (no same-origin access, no cookies) and talks to it by postMessage.
 */
export const BlockContributionSchema = z.object({
  name: LocalNameSchema,
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
  /** The page the iframe loads, a path under base_url. */
  render_path: EndpointPathSchema,
  /** Starting height in CSS pixels; the block can ask to grow. */
  default_height: z.number().int().min(40).max(1200).default(240),
  /** The block's starting source when someone inserts it. */
  initial_source: z.string().max(16 * 1024).default(''),
  /** True when the block can change its own source (editable blocks). */
  editable: z.boolean().default(false),
});
export type BlockContribution = z.infer<typeof BlockContributionSchema>;

export const ExtensionContributionsSchema = z
  .object({
    templates: z.array(TemplateContributionSchema).max(50).default([]),
    ontology: OntologyContributionSchema.optional(),
    prompts: z.array(PromptContributionSchema).max(50).default([]),
    mcp_tools: z.array(McpToolContributionSchema).max(50).default([]),
    importers: z.array(ImporterContributionSchema).max(20).default([]),
    event_handlers: z.array(EventHandlerContributionSchema).max(20).default([]),
    blocks: z.array(BlockContributionSchema).max(20).default([]),
  })
  .strict();
export type ExtensionContributions = z.infer<typeof ExtensionContributionsSchema>;

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

export const ExtensionManifestSchema = z
  .object({
    /** Optional link to the JSON Schema, so editors can check the file as you type. */
    $schema: z.string().max(2048).optional(),
    api_version: z.enum(SUPPORTED_EXTENSION_API_VERSIONS),
    id: ExtensionIdSchema,
    name: z.string().min(1).max(60),
    version: SemverSchema,
    description: z.string().min(1).max(280),
    publisher: z.object({
      name: z.string().min(1).max(80),
      url: z.string().url().max(2048).optional(),
      email: z.string().email().max(254).optional(),
    }),
    homepage: z.string().url().max(2048).optional(),
    repository: z.string().url().max(2048).optional(),
    /** SPDX license id, such as Apache-2.0. */
    license: z.string().min(1).max(64).optional(),
    /** Distral versions it works with, such as ">=0.17.0" or "^0.17.0". */
    engines: z.object({ distral: z.string().min(1).max(64) }),
    permissions: z.array(ExtensionPermissionSchema).default([]),
    runtime: ExtensionRuntimeSchema.optional(),
    contributes: ExtensionContributionsSchema,
  })
  .strict();
export type ExtensionManifest = z.infer<typeof ExtensionManifestSchema>;
/** A manifest as written by hand, before defaults are filled in. */
export type ExtensionManifestInput = z.input<typeof ExtensionManifestSchema>;

/** Where the manifest's JSON Schema is published, for `$schema`. */
export const EXTENSION_MANIFEST_SCHEMA_URL =
  'https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json';

/** The manifest as JSON Schema (draft 2020-12), for editors and other languages. */
export function extensionManifestJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(ExtensionManifestSchema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  return {
    ...schema,
    $id: EXTENSION_MANIFEST_SCHEMA_URL,
    title: 'Distral extension manifest',
    description: `distral-extension.json, ${EXTENSION_API_VERSION}`,
  };
}

export interface ExtensionManifestIssue {
  /** Where the problem is, e.g. contributes.mcp_tools[0].name. */
  path: string;
  message: string;
}

export type ExtensionManifestResult =
  | { ok: true; manifest: ExtensionManifest; warnings: ExtensionManifestIssue[] }
  | { ok: false; issues: ExtensionManifestIssue[] };

function issuePath(parts: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const part of parts) {
    if (typeof part === 'number') out += `[${part}]`;
    else out += out ? `.${String(part)}` : String(part);
  }
  return out || '(manifest)';
}

/** Zod's wording for a missing field is "expected string, received undefined"; say it plainly. */
function friendlyIssueMessage(issue: { code: string; message: string }): string {
  if (issue.code === 'invalid_type' && /received undefined$/.test(issue.message)) return 'Missing';
  if (issue.code === 'unrecognized_keys') return issue.message.replace(/^Unrecognized keys?:/, 'Not a known field:');
  return issue.message;
}

/** The permissions each contribution needs to work at all. */
export function requiredPermissions(contributes: ExtensionContributions): ExtensionPermission[] {
  const need = new Set<ExtensionPermission>();
  if (contributes.importers.length > 0) need.add('import:files');
  for (const handler of contributes.event_handlers) {
    need.add('events:metadata');
    if (handler.include_content) need.add('events:content');
  }
  const order = Object.keys(EXTENSION_PERMISSIONS) as ExtensionPermission[];
  return order.filter((p) => need.has(p));
}

/** True when the manifest has anything that runs in the extension's service. */
export function hasCodeContributions(contributes: ExtensionContributions): boolean {
  return (
    contributes.mcp_tools.length > 0 ||
    contributes.importers.length > 0 ||
    contributes.event_handlers.length > 0 ||
    contributes.blocks.length > 0
  );
}

/**
 * The name an extension's MCP tool is listed under: `<short name>__<tool>`, where
 * the short name is the extension id with dots and dashes as underscores. Keeps
 * tools from different extensions apart, and within the 64 characters clients allow.
 */
export function namespacedToolName(extensionId: string, toolName: string): string {
  return `${extensionId.replace(/[.-]/g, '_')}__${toolName}`;
}
export const MAX_MCP_TOOL_NAME_LENGTH = 64;

/** The info string of a fenced block that renders with an extension block. */
export function blockFenceInfo(extensionId: string, blockName: string): string {
  return `ext:${extensionId}/${blockName}`;
}

/** Reads `ext:<id>/<block>` back, or null for any other info string. */
export function parseBlockFenceInfo(info: string): { extensionId: string; blockName: string } | null {
  const trimmed = info.trim();
  if (!trimmed.startsWith('ext:')) return null;
  const rest = trimmed.slice(4);
  const slash = rest.indexOf('/');
  if (slash < 0) return null;
  const extensionId = rest.slice(0, slash);
  const blockName = rest.slice(slash + 1);
  if (!EXTENSION_ID_RE.test(extensionId) || !LOCAL_NAME_RE.test(blockName)) return null;
  return { extensionId, blockName };
}

function checkUnique(
  items: ReadonlyArray<{ name: string }>,
  where: string,
  issues: ExtensionManifestIssue[],
): void {
  const seen = new Set<string>();
  items.forEach((item, i) => {
    if (seen.has(item.name)) issues.push({ path: `contributes.${where}[${i}].name`, message: `"${item.name}" is used twice` });
    seen.add(item.name);
  });
}

/**
 * Validates a manifest and checks what a schema can't: that the permissions it
 * declares cover its contributions, that code contributions have a runtime, and
 * that names don't collide. Issues come back with paths an author can act on.
 */
export function parseExtensionManifest(
  input: unknown,
  options: { distralVersion?: string; allowReservedPublisher?: boolean } = {},
): ExtensionManifestResult {
  const parsed = ExtensionManifestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({ path: issuePath(issue.path), message: friendlyIssueMessage(issue) })),
    };
  }
  const manifest = parsed.data;
  const issues: ExtensionManifestIssue[] = [];
  const warnings: ExtensionManifestIssue[] = [];
  const c = manifest.contributes;

  const publisher = manifest.id.split('.')[0]!;
  if (!options.allowReservedPublisher && (RESERVED_EXTENSION_PUBLISHERS as readonly string[]).includes(publisher)) {
    issues.push({ path: 'id', message: `The "${publisher}." prefix is reserved for official Distral extensions` });
  }

  if (hasCodeContributions(c) && !manifest.runtime) {
    issues.push({ path: 'runtime', message: 'Tools, importers, event handlers and blocks need a runtime with a base_url' });
  }
  if (!hasCodeContributions(c) && manifest.runtime) {
    warnings.push({ path: 'runtime', message: 'runtime is set but nothing uses it' });
  }

  const declared = new Set(manifest.permissions);
  for (const p of requiredPermissions(c)) {
    if (!declared.has(p)) issues.push({ path: 'permissions', message: `Add "${p}": ${EXTENSION_PERMISSIONS[p]}` });
  }
  if (declared.has('events:content') && !declared.has('events:metadata')) {
    issues.push({ path: 'permissions', message: '"events:content" also needs "events:metadata"' });
  }
  if (declared.has('pages:write') && !declared.has('pages:read')) {
    warnings.push({ path: 'permissions', message: '"pages:write" without "pages:read" can\'t check a page before changing it' });
  }

  checkUnique(c.templates, 'templates', issues);
  checkUnique(c.prompts, 'prompts', issues);
  checkUnique(c.mcp_tools, 'mcp_tools', issues);
  checkUnique(c.importers, 'importers', issues);
  checkUnique(c.event_handlers, 'event_handlers', issues);
  checkUnique(c.blocks, 'blocks', issues);

  c.mcp_tools.forEach((tool, i) => {
    const full = namespacedToolName(manifest.id, tool.name);
    if (full.length > MAX_MCP_TOOL_NAME_LENGTH) {
      issues.push({
        path: `contributes.mcp_tools[${i}].name`,
        message: `Listed as "${full}", which is longer than ${MAX_MCP_TOOL_NAME_LENGTH} characters; shorten the tool or extension name`,
      });
    }
    if (tool.annotations.read_only && tool.annotations.destructive) {
      issues.push({ path: `contributes.mcp_tools[${i}].annotations`, message: 'A tool can\'t be both read_only and destructive' });
    }
  });

  c.prompts.forEach((prompt, i) => {
    checkUnique(prompt.arguments, `prompts[${i}].arguments`, issues);
  });

  if (!isValidVersionRange(manifest.engines.distral)) {
    issues.push({ path: 'engines.distral', message: 'Use a range like ">=0.17.0", "^0.17.0", "0.17.x" or "*"' });
  } else if (options.distralVersion && !satisfiesVersionRange(options.distralVersion, manifest.engines.distral)) {
    issues.push({
      path: 'engines.distral',
      message: `Needs Distral ${manifest.engines.distral}; this server is ${options.distralVersion}`,
    });
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, manifest, warnings };
}

// ---------------------------------------------------------------------------
// Version ranges (the small subset manifests use; no dependency on semver)
// ---------------------------------------------------------------------------

type Version = [number, number, number, string | null];

function parseVersion(value: string): Version | null {
  const m = SEMVER_RE.exec(value.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? m[4].slice(1) : null];
}

function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i += 1) {
    const d = (a[i] as number) - (b[i] as number);
    if (d !== 0) return d;
  }
  // A pre-release sorts before its release: 1.0.0-beta < 1.0.0.
  if (a[3] === b[3]) return 0;
  if (a[3] === null) return 1;
  if (b[3] === null) return -1;
  return a[3] < b[3] ? -1 : 1;
}

type Comparator = { op: '>=' | '>' | '<=' | '<' | '='; v: Version };

function parseRangePart(part: string): Comparator[] | null {
  const p = part.trim();
  if (p === '*' || p === 'x') return [];
  const xRange = /^(\d{1,9})\.(\d{1,9}|x)(\.x)?$/.exec(p) ?? /^(\d{1,9})\.(\d{1,9})\.x$/.exec(p);
  if (xRange) {
    const major = Number(xRange[1]);
    if (xRange[2] === 'x') return [{ op: '>=', v: [major, 0, 0, null] }, { op: '<', v: [major + 1, 0, 0, null] }];
    const minor = Number(xRange[2]);
    return [{ op: '>=', v: [major, minor, 0, null] }, { op: '<', v: [major, minor + 1, 0, null] }];
  }
  if (p.startsWith('^')) {
    const v = parseVersion(p.slice(1));
    if (!v) return null;
    const upper: Version = v[0] > 0 ? [v[0] + 1, 0, 0, null] : v[1] > 0 ? [0, v[1] + 1, 0, null] : [0, 0, v[2] + 1, null];
    return [{ op: '>=', v }, { op: '<', v: upper }];
  }
  if (p.startsWith('~')) {
    const v = parseVersion(p.slice(1));
    if (!v) return null;
    return [{ op: '>=', v }, { op: '<', v: [v[0], v[1] + 1, 0, null] }];
  }
  for (const op of ['>=', '<=', '>', '<', '='] as const) {
    if (p.startsWith(op)) {
      const v = parseVersion(p.slice(op.length));
      return v ? [{ op, v }] : null;
    }
  }
  const exact = parseVersion(p);
  return exact ? [{ op: '=', v: exact }] : null;
}

function parseRange(range: string): Comparator[] | null {
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.length > 4) return null;
  const out: Comparator[] = [];
  for (const part of parts) {
    const cs = parseRangePart(part);
    if (!cs) return null;
    out.push(...cs);
  }
  return out;
}

export function isValidVersionRange(range: string): boolean {
  return parseRange(range) !== null;
}

/** True when `version` is in `range`. Supports *, x-ranges, ^, ~, comparators and spaces as AND. */
export function satisfiesVersionRange(version: string, range: string): boolean {
  const v = parseVersion(version);
  const comparators = parseRange(range);
  if (!v || !comparators) return false;
  return comparators.every(({ op, v: target }) => {
    const d = compareVersions(v, target);
    switch (op) {
      case '>=':
        return d >= 0;
      case '>':
        return d > 0;
      case '<=':
        return d <= 0;
      case '<':
        return d < 0;
      case '=':
        return d === 0;
    }
  });
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export const ExtensionEventActorSchema = z.object({
  /** The person or agent who made the change. */
  subject: z.string(),
  /** The client it came through, such as an OAuth client id or "web". */
  client: z.string(),
  type: z.enum(['human', 'agent', 'system']),
});

/** What Distral posts to an event handler's endpoint. */
export const ExtensionEventSchema = z.object({
  api_version: z.literal(EXTENSION_API_VERSION),
  /** Unique per event. Deliveries can repeat, so handlers should skip ids they have seen. */
  id: z.string().min(1),
  type: ExtensionEventTypeSchema,
  occurred_at: z.string(),
  workspace: z.string(),
  actor: ExtensionEventActorSchema,
  data: z.object({
    page_id: z.string().optional(),
    page_path: z.string().optional(),
    title: z.string().optional(),
    /** The Git commit the change made, when it made one. */
    commit_sha: z.string().optional(),
    /** For page.moved: where the page was before. */
    previous_path: z.string().optional(),
    proposal_id: z.string().optional(),
    proposal_status: z.string().optional(),
    comment_id: z.string().optional(),
    summary: z.string().optional(),
    /** Page Markdown, only for handlers granted events:content that asked for it. */
    markdown: z.string().optional(),
  }),
  /** The Distral server's public URL. */
  distral_url: z.string().optional(),
  /** A short-lived token for calling Distral back, as in ExtensionCallContext. Only with a page permission. */
  distral_token: z.string().optional(),
  distral_token_expires_at: z.string().optional(),
});
export type ExtensionEvent = z.infer<typeof ExtensionEventSchema>;

// ---------------------------------------------------------------------------
// Runtime calls
// ---------------------------------------------------------------------------

/**
 * Every request Distral makes to a runtime carries these headers. The signature
 * is HMAC-SHA256 over `<timestamp>.<raw body>` with the secret Distral generated
 * when the extension was enabled, as `t=<unix seconds>,v1=<hex>`. Receivers
 * should reject timestamps more than five minutes off.
 */
/**
 * An extension directory: a JSON file listing extensions an admin can add from the Extensions
 * settings. Anyone can publish one (a company's own list, or a public list); a server reads the
 * directories in EXTENSIONS_DIRECTORY_URLS. Adding an extension from a directory fetches its
 * manifest from `manifest_url` and adds it switched off, exactly like pasting the manifest.
 */
export const EXTENSION_DIRECTORY_VERSION = 'distral.extension-directory/v1';

export const ExtensionDirectoryEntrySchema = z.object({
  id: ExtensionIdSchema,
  name: z.string().min(1).max(60),
  description: z.string().min(1).max(280),
  publisher: z.object({ name: z.string().min(1).max(80), url: z.string().url().optional() }),
  version: z.string().min(1).max(40),
  /** Where the manifest is served, such as https://ext.example.com/distral-extension.json. */
  manifest_url: z.string().url().max(2000),
  homepage: z.string().url().max(2000).optional(),
  /** What it asks for, shown before anyone adds it. The manifest is what counts. */
  permissions: z.array(ExtensionPermissionSchema).max(10).default([]),
  /** What it adds: tools, importers, blocks and so on, for the list. */
  kinds: z
    .array(z.enum(['templates', 'ontology', 'prompts', 'mcp_tools', 'importers', 'event_handlers', 'blocks']))
    .max(7)
    .default([]),
});
export type ExtensionDirectoryEntry = z.infer<typeof ExtensionDirectoryEntrySchema>;

export const ExtensionDirectorySchema = z.object({
  /** Editors use it for completion; Distral ignores it. */
  $schema: z.string().max(2048).optional(),
  api_version: z.literal(EXTENSION_DIRECTORY_VERSION),
  name: z.string().min(1).max(80),
  extensions: z.array(ExtensionDirectoryEntrySchema).max(500),
});
export type ExtensionDirectory = z.infer<typeof ExtensionDirectorySchema>;

export const EXTENSION_HEADERS = {
  signature: 'distral-signature',
  extensionId: 'distral-extension-id',
  requestId: 'distral-request-id',
  apiVersion: 'distral-api-version',
} as const;
export const EXTENSION_SIGNATURE_TOLERANCE_SECONDS = 300;

/** Who and where a runtime call is for. */
export const ExtensionCallContextSchema = z.object({
  request_id: z.string(),
  workspace: z.string(),
  /** The person or agent whose action led to the call. */
  actor: ExtensionEventActorSchema,
  /** The Distral server's public URL, for building links back to pages. */
  distral_url: z.string(),
  /**
   * A short-lived bearer token for calling Distral back (its MCP endpoint or
   * /api), acting as the extension with exactly the page permissions an admin
   * granted. Only sent when one of pages:read, pages:propose or pages:write was
   * granted. Don't store it; a new one comes with every call.
   */
  distral_token: z.string().optional(),
  /** When distral_token stops working (ISO time). */
  distral_token_expires_at: z.string().optional(),
});
export type ExtensionCallContext = z.infer<typeof ExtensionCallContextSchema>;

/** POST to an MCP tool's endpoint. */
export const ToolCallRequestSchema = z.object({
  api_version: z.literal(EXTENSION_API_VERSION),
  tool: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  context: ExtensionCallContextSchema,
});
export type ToolCallRequest = z.infer<typeof ToolCallRequestSchema>;

export const ToolCallResponseSchema = z.object({
  /** Text the assistant sees. Keep it short; it lands in a model's context. */
  content: z
    .array(z.object({ type: z.literal('text'), text: z.string().max(256 * 1024) }))
    .min(1)
    .max(20),
  is_error: z.boolean().default(false),
});
export type ToolCallResponse = z.infer<typeof ToolCallResponseSchema>;

/** POST to an importer's endpoint. The file comes base64-encoded. */
export const ImportRequestSchema = z.object({
  api_version: z.literal(EXTENSION_API_VERSION),
  importer: z.string(),
  file: z.object({
    filename: z.string(),
    /** Where the file sits inside the uploaded export, such as `notes/plan.opml`. */
    path: z.string().optional(),
    content_base64: z.string(),
    size: z.number().int().nonnegative(),
  }),
  context: ExtensionCallContextSchema,
});
export type ImportRequest = z.infer<typeof ImportRequestSchema>;

export const ImportResponseSchema = z.object({
  documents: z
    .array(
      z.object({
        filename: z.string().min(1).max(255),
        title: z.string().min(1).max(200),
        markdown: z.string().max(2 * 1024 * 1024),
        page_type: PageTypeSchema.optional(),
        tags: z.array(z.string().max(40)).max(20).default([]),
        /**
         * Optional id for this document, so other documents can sit under it (`parent_key`) or link
         * to it with `[[distral-import:page:<key>]]` in their Markdown. Unique within one answer.
         */
        key: z.string().min(1).max(300).optional(),
        /** The `key` of the document this one sits under. */
        parent_key: z.string().min(1).max(300).optional(),
        /** Folders to put the page in, below where the file was in the export. */
        folders: z.array(z.string().min(1).max(120)).max(10).optional(),
        /** What could not come along, in words for the person importing. */
        warnings: z.array(z.string().max(500)).max(20).default([]),
      }),
    )
    .max(500),
});
export type ImportResponse = z.infer<typeof ImportResponseSchema>;

/** Messages between the editor and a block's iframe, sent with postMessage. */
export const BlockHostMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('distral:block:init'),
    api_version: z.literal(EXTENSION_API_VERSION),
    source: z.string(),
    editable: z.boolean(),
    theme: z.enum(['light', 'dark']),
  }),
  z.object({ type: z.literal('distral:block:theme'), theme: z.enum(['light', 'dark']) }),
]);
export type BlockHostMessage = z.infer<typeof BlockHostMessageSchema>;

export const BlockFrameMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('distral:block:ready') }),
  z.object({ type: z.literal('distral:block:resize'), height: z.number().int().min(40).max(4000) }),
  /** Only honored for editable blocks. Replaces the fenced block's source. */
  z.object({ type: z.literal('distral:block:update'), source: z.string().max(64 * 1024) }),
]);
export type BlockFrameMessage = z.infer<typeof BlockFrameMessageSchema>;
