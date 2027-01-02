import { z } from 'zod';
import { trimCharEnd, type AuthPrincipal, type PageFrontmatter } from '@distral/shared';

/** Where a wiki keeps its page rules. Changed only through Git: no page, tool or API writes here. */
export const PAGE_RULES_PATH = '.distral/policies.yaml';

const Names = z.array(z.string().trim().min(1)).min(1);

/** Every field that is present has to match. A misspelled field is an error, never ignored. */
const MatchSchema = z
  .object({
    roles: z.array(z.enum(['owner', 'admin', 'editor', 'viewer'])).min(1).optional(),
    subjects: Names.optional(),
    actor_types: z.array(z.enum(['agent', 'human'])).min(1).optional(),
    client_prefixes: Names.optional(),
    workspaces: Names.optional(),
    /** A folder (`wiki/hr`) or one page (`wiki/hr/pay.md`). */
    path_prefixes: z.array(z.string().trim().regex(/^(wiki|docs)(\/|$)/, 'must start with wiki/ or docs/')).min(1).optional(),
    statuses: Names.optional(),
    tags: Names.optional(),
    properties: z.record(z.string().min(1), z.array(z.union([z.string(), z.number(), z.boolean()])).min(1)).optional(),
  })
  .strict();

export const PageRuleSchema = z
  .object({
    id: z.string().min(1).max(120),
    description: z.string().max(400).optional(),
    effect: z.enum(['allow', 'deny']),
    /**
     * `deny` + `read` hides the page, so it can't be changed either; `deny` + `write` leaves it
     * readable. `allow` + `write` lets people read and change it.
     */
    access: z.enum(['read', 'write']).default('read'),
    match: MatchSchema.default({}),
  })
  .strict();

export const PageRulesDocumentSchema = z
  .object({
    version: z.literal(1),
    /** What happens to a page no rule matches. */
    default_effect: z.enum(['allow', 'deny']).default('allow'),
    rules: z.array(PageRuleSchema).max(500).default([]),
  })
  .strict();

export type PageRule = z.infer<typeof PageRuleSchema>;
export type PageRulesDocument = z.infer<typeof PageRulesDocumentSchema>;

/**
 * The rules for a server that isn't licensed for them, such as one whose license ran out. Telling
 * people apart is what the license is for, so a page closed to anybody is closed to everybody and
 * the rest of the wiki stays open. Nothing a rule hid comes into view.
 */
export function withoutTellingPeopleApart(doc: PageRulesDocument): PageRulesDocument {
  const aboutSomebody = ({ match: m }: PageRule) => Boolean(m.roles || m.subjects || m.actor_types || m.client_prefixes);
  return {
    ...doc,
    rules: doc.rules
      .filter((r) => r.effect === 'deny' || !aboutSomebody(r))
      .map((r) => {
        const { roles: _r, subjects: _s, actor_types: _a, client_prefixes: _c, ...pages } = r.match;
        return { ...r, match: pages };
      }),
  };
}

/** Who is asking, as far as a rule can tell. */
export type RuleReader = Pick<AuthPrincipal, 'subject' | 'clientId' | 'workspaces'> &
  Partial<Pick<AuthPrincipal, 'role' | 'actorType'>>;

export interface PageRef {
  path: string;
  workspace: string;
  /** What the page says about itself. Without it, rules about status, tags or properties hide the page. */
  frontmatter?: Pick<PageFrontmatter, 'status' | 'tags' | 'properties'>;
}

const fold = (s: string) => s.normalize('NFC').toLowerCase();

function underPrefix(pagePath: string, prefix: string): boolean {
  // Compared without case, because some disks open wiki/HR/pay.md and wiki/hr/pay.md as one file.
  const p = fold(pagePath);
  const folder = trimCharEnd(fold(prefix), '/');
  return p === folder || p.startsWith(`${folder}/`);
}

function matchesReader(rule: PageRule, reader: RuleReader): boolean {
  const m = rule.match;
  if (m.roles && !(reader.role && m.roles.includes(reader.role))) return false;
  if (m.subjects && !m.subjects.includes(reader.subject)) return false;
  if (m.actor_types && !m.actor_types.includes(reader.actorType ?? 'agent')) return false;
  if (m.client_prefixes && !m.client_prefixes.some((p) => reader.clientId.startsWith(p))) return false;
  return true;
}

const looksInside = (rule: PageRule) => Boolean(rule.match.statuses || rule.match.tags || rule.match.properties);

/** Whether a rule is about this page, or null when that depends on something not known about it. */
function matchesPage(rule: PageRule, page: PageRef): boolean | null {
  const m = rule.match;
  if (m.workspaces && !m.workspaces.includes('*') && !m.workspaces.includes(page.workspace)) return false;
  if (m.path_prefixes && !m.path_prefixes.some((p) => underPrefix(page.path, p))) return false;
  if (!looksInside(rule)) return true;
  const fm = page.frontmatter;
  if (!fm) return null;
  if (m.statuses && !m.statuses.includes(fm.status)) return false;
  if (m.tags && !m.tags.some((t) => fm.tags.includes(t))) return false;
  for (const [key, wanted] of Object.entries(m.properties ?? {})) {
    const value = Object.hasOwn(fm.properties, key) ? fm.properties[key] : undefined;
    const values = Array.isArray(value) ? value : [value];
    if (!values.some((v) => v !== undefined && (wanted as unknown[]).includes(v))) return false;
  }
  return true;
}

export type PageAccess = 'none' | 'read' | 'write';

/** Page rules with everything that doesn't depend on the page already decided for one reader. */
export class ReaderRules {
  private readonly deny: PageRule[];
  private readonly allow: PageRule[];

  constructor(
    private readonly doc: PageRulesDocument,
    reader: RuleReader,
  ) {
    const mine = doc.rules.filter((r) => matchesReader(r, reader));
    this.deny = mine.filter((r) => r.effect === 'deny');
    this.allow = mine.filter((r) => r.effect === 'allow');
  }

  /** Whether the answer for some page depends on its status, tags or properties. */
  get looksInside(): boolean {
    return [...this.deny, ...this.allow].some(looksInside);
  }

  /** What the rules leave open. Deny wins over allow, and anything unknown counts against the reader. */
  access(page: PageRef): PageAccess {
    const denied = this.deny.filter((r) => matchesPage(r, page) !== false);
    if (denied.some((r) => r.access === 'read')) return 'none';
    let most: PageAccess = 'write';
    if (this.doc.default_effect === 'deny') {
      const allowed = this.allow.filter((r) => matchesPage(r, page) === true);
      if (allowed.length === 0) return 'none';
      if (!allowed.some((r) => r.access === 'write')) most = 'read';
    }
    return denied.length > 0 ? 'read' : most;
  }

  /** Whether no rule hides anything from this reader anywhere. */
  get opensEverything(): boolean {
    return this.doc.default_effect === 'allow' && !this.deny.some((r) => r.access === 'read');
  }

  /**
   * Whether every page that is or could be in a workspace is open to this reader. Things that
   * belong to a workspace and not to a page (raw captures, reconciled facts) are only for those
   * readers, since what they say can't be traced to a page a rule hides.
   */
  opensWhole(workspace: string, need: 'read' | 'write' = 'read'): boolean {
    const mayTouch = (r: PageRule) =>
      (!r.match.workspaces || r.match.workspaces.includes('*') || r.match.workspaces.includes(workspace)) &&
      (!r.match.path_prefixes || r.match.path_prefixes.some((p) => mayHold(p, workspace)));
    if (this.deny.some((r) => (need === 'write' || r.access === 'read') && mayTouch(r))) return false;
    if (this.doc.default_effect === 'allow') return true;
    const covering = this.allow.filter(
      (r) =>
        (need === 'read' || r.access === 'write') &&
        (!r.match.workspaces || r.match.workspaces.includes('*') || r.match.workspaces.includes(workspace)) &&
        !looksInside(r),
    );
    if (covering.some((r) => !r.match.path_prefixes)) return true;
    const prefixes = covering.flatMap((r) => r.match.path_prefixes ?? []).map(segments);
    const coversWiki = prefixes.some((s) => s.length === 1 && s[0] === 'wiki');
    const coversDocs = prefixes.some((s) => s.length === 1 && s[0] === 'docs');
    return coversWiki && coversDocs;
  }
}

const segments = (prefix: string) => fold(prefix).split('/').filter(Boolean);
const DOCS_RESERVED = new Set(['specs', 'guides', 'api-reference']);

/**
 * Whether a path prefix can lead into a workspace. Top-level pages and the shared folders under
 * `docs/` (`docs/specs`, `docs/guides`, `docs/api-reference`) can hold pages of any workspace.
 */
function mayHold(prefix: string, workspace: string): boolean {
  const [root, folder] = segments(prefix);
  if (!folder || folder.endsWith('.md')) return true;
  if (root === 'docs' && DOCS_RESERVED.has(folder)) return true;
  return folder === fold(workspace);
}
