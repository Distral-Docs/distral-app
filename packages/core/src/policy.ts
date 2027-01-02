import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  AuthorizationError,
  DistralError,
  NotFoundError,
  OntologySchema,
  PageFrontmatterSchema,
  PolicyError,
  TaxonomySchema,
  ValidationError,
  WorkspacePolicySchema,
  type AuthPrincipal,
  type AuthorizationBasis,
  type Ontology,
  type Scope,
  type Taxonomy,
  type WorkspacePolicy,
} from '@distral/shared';
import type { GitKnowledgeStore } from './git-store.js';
import {
  PAGE_RULES_PATH,
  PageRulesDocumentSchema,
  ReaderRules,
  withoutTellingPeopleApart,
  type RuleReader,
  type PageRef,
  type PageRulesDocument,
} from './page-rules.js';

export type MutationOperation = 'create' | 'update' | 'link' | 'supersede' | 'move' | 'delete';

/**
 * What a check is about: one page, or `'each page'` when the caller goes on to leave out every
 * page the reader can't open. Without either, a reader some page is hidden from is refused, so
 * forgetting to say closes a door instead of leaving one open.
 */
export type CheckedPage = PageRef | 'each page';

/** The part of an indexed page's frontmatter that rules can be about; undefined when it can't be read. */
export function pageFactsFromJson(json: string | null): PageRef['frontmatter'] {
  if (!json) return undefined;
  try {
    const parsed = PageFrontmatterSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const PAGE_RULES_NEED_LICENSE = `This wiki has page rules (${PAGE_RULES_PATH}), which need a Distral Enterprise license. Without one, pages a rule closes to anybody are closed to everybody. Add the license, or remove the file to open them.`;

type LoadedRules = { stamp: string; rules: PageRulesDocument | null; error?: DistralError };

export class PolicyEngine {
  private readonly store: GitKnowledgeStore;
  private readonly pageRulesLicensed: boolean;
  private pageFacts: (pagePath: string) => PageRef['frontmatter'] | undefined = () => undefined;
  private workspacePages: (workspace: string) => ReadonlyArray<{ path: string; workspace: string }> = () => [];
  private loaded: LoadedRules | null = null;
  /** The server's own readers, such as live documents, which check each person themselves. */
  private readonly ownReaders = new WeakSet<object>();

  constructor(store: GitKnowledgeStore, options: { pageRules?: boolean } = {}) {
    this.store = store;
    this.pageRulesLicensed = options.pageRules === true;
  }

  /** How to look up a page's status, tags and properties when a caller only has its path. */
  setPageFacts(lookup: (pagePath: string) => PageRef['frontmatter'] | undefined): void {
    this.pageFacts = lookup;
  }

  /** How to list indexed pages belonging to a workspace (catches frontmatter workspace mismatches). */
  setWorkspacePages(lookup: (workspace: string) => ReadonlyArray<{ path: string; workspace: string }>): void {
    this.workspacePages = lookup;
  }

  trustOwnReader(principal: AuthPrincipal): void {
    this.ownReaders.add(principal);
  }

  /**
   * The wiki's page rules, or null when it has none. Read again whenever the file changes. A file
   * that is there but can't be used closes every page until it is fixed: guessing could show
   * somebody a page that was meant to be hidden.
   */
  private pageRules(): PageRulesDocument | null {
    const file = path.join(this.store.repoDir, PAGE_RULES_PATH);
    let stamp: string;
    try {
      const stat = statSync(file, { bigint: true });
      stamp = `${stat.mtimeNs}:${stat.size}:${stat.ino}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && (err as NodeJS.ErrnoException).code !== 'ENOTDIR') throw err;
      this.loaded = null;
      return null;
    }
    if (this.loaded?.stamp !== stamp) this.loaded = { stamp, ...this.parsePageRules(file) };
    if (this.loaded.error) throw this.loaded.error;
    return this.loaded.rules;
  }

  private parsePageRules(file: string): { rules: PageRulesDocument | null; error?: DistralError } {
    let problems: string[];
    try {
      const parsed = PageRulesDocumentSchema.safeParse(YAML.parse(readFileSync(file, 'utf8')));
      if (parsed.success) return { rules: this.pageRulesLicensed ? parsed.data : withoutTellingPeopleApart(parsed.data) };
      problems = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'file'}: ${i.message}`);
    } catch (err) {
      problems = [err instanceof Error ? err.message.split('\n')[0]! : 'not readable'];
    }
    return {
      rules: null,
      error: new DistralError(
        'PAGE_RULES_INVALID',
        `Pages are closed until ${PAGE_RULES_PATH} is fixed in the wiki's Git repository. ${problems.join('; ')}`,
        503,
      ),
    };
  }

  /** What keeps page rules from working as written, for the server log. Null when nothing does. */
  pageRulesProblem(): string | null {
    try {
      return this.pageRules() && !this.pageRulesLicensed ? PAGE_RULES_NEED_LICENSE : null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  private rulesFor(reader: RuleReader): ReaderRules | null {
    const rules = this.pageRules();
    return rules && !this.ownReaders.has(reader) ? new ReaderRules(rules, reader) : null;
  }

  private withFacts(rules: ReaderRules, page: PageRef): PageRef {
    return page.frontmatter || !rules.looksInside ? page : { ...page, frontmatter: this.pageFacts(page.path) };
  }

  /** A check to run over many pages: whether this reader may open each, by space and by page rules. */
  readableBy(reader: RuleReader): (page: PageRef) => boolean {
    const rules = this.rulesFor(reader);
    const all = reader.workspaces.includes('*');
    return (page) =>
      (all || reader.workspaces.includes(page.workspace)) &&
      (!rules || rules.access(this.withFacts(rules, page)) !== 'none');
  }

  /**
   * Whether no rule hides a page from anybody, for what is served without sign-in. A rule that names
   * people can't be checked against somebody unknown, so it counts as if it named them.
   */
  openToAnyone(): (page: PageRef) => boolean {
    const written = this.pageRules();
    if (!written) return () => true;
    const rules = new ReaderRules(withoutTellingPeopleApart(written), { subject: '', clientId: '', workspaces: ['*'] });
    return (page) => rules.access(this.withFacts(rules, page)) !== 'none';
  }

  canReadPage(reader: RuleReader, page: PageRef): boolean {
    return this.readableBy(reader)(page);
  }

  /** The same check for rows of the search index; undefined when there is nothing to leave out. */
  indexFilter(
    reader: RuleReader,
  ): ((row: { path: string; workspace: string; is_raw: boolean; frontmatter_json: string }) => boolean) | undefined {
    const rules = this.rulesFor(reader);
    if (!rules || rules.opensEverything) return undefined;
    return (row) =>
      row.is_raw
        ? rules.opensWhole(row.workspace)
        : rules.access({ path: row.path, workspace: row.workspace, frontmatter: pageFactsFromJson(row.frontmatter_json) }) !== 'none';
  }

  /** For things kept by page address, such as notifications. Without one, the whole space has to be open. */
  opensPath(reader: RuleReader, workspace: string, pagePath: string | null): boolean {
    return pagePath
      ? this.canReadPage(reader, { path: pagePath, workspace })
      : this.opensWholeWorkspace(reader, workspace);
  }

  /** Whether page rules hide nothing from this reader, so their spaces alone decide. */
  hidesNothing(reader: RuleReader): boolean {
    return this.rulesFor(reader)?.opensEverything ?? true;
  }

  /** Whether this reader can open every page of the wiki. */
  opensEverything(reader: RuleReader): boolean {
    return reader.workspaces.includes('*') && this.hidesNothing(reader);
  }

  /** Whether no page of a space is, or could be, hidden from this reader. */
  opensWholeWorkspace(reader: RuleReader, workspace: string): boolean {
    if (!reader.workspaces.includes('*') && !reader.workspaces.includes(workspace)) return false;
    const rules = this.rulesFor(reader);
    if (!rules) return true;
    return rules.opensWhole(workspace) && this.workspacePages(workspace).every((p) => this.canReadPage(reader, p));
  }

  /**
   * The reader's spaces without those that hold something hidden from them: for counts, word lists
   * and reconciled facts, which can't be split by page. `known` names the wiki's spaces.
   */
  wholeWorkspaces(reader: RuleReader, known: () => Iterable<string>): string[] {
    const rules = this.rulesFor(reader);
    if (!rules || rules.opensEverything) return reader.workspaces;
    const spaces = reader.workspaces.includes('*') ? [...new Set(known())] : reader.workspaces;
    return spaces.filter((ws) => this.opensWholeWorkspace(reader, ws));
  }

  async loadWorkspacePolicy(): Promise<WorkspacePolicy> {
    const raw = await this.store.readRawRepoFile('_schema/workspace-policy.yaml');
    const parsed = YAML.parse(raw);
    const res = WorkspacePolicySchema.safeParse(parsed);
    if (!res.success) {
      throw new ValidationError('Invalid _schema/workspace-policy.yaml', {
        issues: res.error.issues,
      });
    }
    return res.data;
  }

  /** The typed ontology, or null when the repository has no _schema/ontology.yaml. */
  async loadOntology(): Promise<Ontology | null> {
    let raw: string;
    try {
      raw = await this.store.readRawRepoFile('_schema/ontology.yaml');
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
    const res = OntologySchema.safeParse(YAML.parse(raw));
    if (!res.success) {
      throw new ValidationError('Invalid _schema/ontology.yaml', { issues: res.error.issues });
    }
    return res.data;
  }

  async loadTaxonomy(): Promise<Taxonomy> {
    const raw = await this.store.readRawRepoFile('_schema/taxonomy.yaml');
    const parsed = YAML.parse(raw);
    const res = TaxonomySchema.safeParse(parsed);
    if (!res.success) {
      throw new ValidationError('Invalid _schema/taxonomy.yaml', {
        issues: res.error.issues,
      });
    }
    return res.data;
  }

  assertScope(principal: AuthPrincipal, required: Scope): void {
    if (!principal.scopes.includes(required)) {
      throw new AuthorizationError(
        'INSUFFICIENT_SCOPE',
        `Missing required scope "${required}"`,
        {
          required_scope: required,
          granted_scopes: principal.scopes,
        },
      );
    }
  }

  /** Throws unless the page is open to this reader. */
  assertPageRead(principal: AuthPrincipal, page: PageRef): void {
    this.assertWorkspaceAccess(principal, page.workspace, page);
  }

  assertWorkspaceAccess(principal: AuthPrincipal, workspace: string, page?: CheckedPage): void {
    if (!principal.workspaces.includes('*') && !principal.workspaces.includes(workspace)) {
      throw new AuthorizationError(
        'WORKSPACE_FORBIDDEN',
        `Principal does not have access to workspace "${workspace}"`,
        {
          requested_workspace: workspace,
          allowed_workspaces: principal.workspaces,
        },
      );
    }
    if (page === 'each page') return;
    const rules = this.rulesFor(principal);
    if (!rules) return;
    if (page) {
      if (rules.access(this.withFacts(rules, { ...page, workspace })) !== 'none') return;
      // Without its address: whoever asked by id, or for an image, hasn't got it.
      throw new AuthorizationError(
        'WORKSPACE_FORBIDDEN',
        this.pageRulesLicensed ? "This wiki's page rules don't let you open this page." : PAGE_RULES_NEED_LICENSE,
      );
    }
    if (rules.opensWhole(workspace)) return;
    throw new AuthorizationError(
      'WORKSPACE_FORBIDDEN',
      `This wiki's page rules hide some pages of "${workspace}" from you, so this is closed to you there.`,
      { requested_workspace: workspace },
    );
  }

  /**
   * Writes need more than read access: a user granted read-only access to a
   * workspace can see it but not change it.
   */
  assertWorkspaceWrite(
    principal: AuthPrincipal,
    workspace: string,
    options: { proposal?: boolean; page?: CheckedPage } = {},
  ): void {
    if (principal.pinnedSnapshotId) {
      throw new AuthorizationError(
        'SNAPSHOT_PIN_REQUIRED',
        'This credential is pinned to a snapshot, so it can only read.',
        { pinned_snapshot_id: principal.pinnedSnapshotId },
      );
    }
    this.assertWorkspaceAccess(principal, workspace, options.page);
    if (principal.proposeOnly && !options.proposal) {
      throw new AuthorizationError(
        'PROPOSALS_ONLY',
        'This credential can only suggest changes. Use propose_change; a person approves it.',
        { workspace },
      );
    }
    const writable = principal.writeWorkspaces ?? principal.workspaces;
    if (writable.includes('*') || writable.includes(workspace)) {
      const { page } = options;
      if (page === 'each page' || options.proposal) return;
      const rules = this.rulesFor(principal);
      if (!rules) return;
      if (
        page
          ? rules.access(this.withFacts(rules, { ...page, workspace })) === 'write'
          : rules.opensWhole(workspace, 'write') &&
            this.workspacePages(workspace).every((p) => rules.access(this.withFacts(rules, { ...p, workspace })) === 'write')
      )
        return;
      throw new AuthorizationError(
        'WORKSPACE_FORBIDDEN',
        page
          ? "This wiki's page rules let you read this page but not change it."
          : `This wiki's page rules keep you from changing some pages of "${workspace}", so this is closed to you there.`,
        page ? { page_path: page.path } : { requested_workspace: workspace },
      );
    }
    throw new AuthorizationError(
      'WORKSPACE_FORBIDDEN',
      `Principal can read workspace "${workspace}" but not change it`,
      {
        requested_workspace: workspace,
        writable_workspaces: writable,
      },
    );
  }

  assertMutationAuthorization(
    principal: AuthPrincipal,
    policy: WorkspacePolicy,
    operation: MutationOperation,
    workspace: string,
    basis?: AuthorizationBasis,
    options: { proposal?: boolean; page?: CheckedPage } = {},
  ): void {
    this.assertWorkspaceWrite(principal, workspace, options);
    if (!policy.require_mutation_intent) {
      return;
    }

    if (!basis) {
      throw new PolicyError(
        'AUTHORIZATION_POLICY_REQUIRED',
        'Mutations require explicit user_directed intent or an authorized scoped_task_policy.',
        { operation, workspace },
      );
    }

    if (basis.mode === 'user_directed') {
      if (basis.user_intent_summary.trim().length < 3) {
        throw new PolicyError(
          'AUTHORIZATION_POLICY_REQUIRED',
          'user_intent_summary must explain the user instruction authorizing this write.',
        );
      }
      return;
    }

    // scoped_task_policy
    if (principal.taskPolicyId && principal.taskPolicyId !== basis.policy_id) {
      throw new PolicyError(
        'POLICY_VIOLATION',
        `Credential is bound to task policy "${principal.taskPolicyId}", not "${basis.policy_id}".`,
        {
          bound_policy_id: principal.taskPolicyId,
          requested_policy_id: basis.policy_id,
        },
      );
    }

    const matched = policy.scoped_task_policies.find((p) => p.id === basis.policy_id);
    if (!matched || !matched.enabled) {
      throw new PolicyError(
        'AUTHORIZATION_POLICY_REQUIRED',
        `Scoped task policy "${basis.policy_id}" is not defined or disabled in _schema/workspace-policy.yaml.`,
        { policy_id: basis.policy_id },
      );
    }

    if (
      !matched.allowed_workspaces.includes('*') &&
      !matched.allowed_workspaces.includes(workspace)
    ) {
      throw new PolicyError(
        'POLICY_VIOLATION',
        `Scoped task policy "${basis.policy_id}" does not permit writes to workspace "${workspace}".`,
        { policy_id: basis.policy_id, workspace },
      );
    }

    if (!matched.allowed_operations.includes(operation)) {
      throw new PolicyError(
        'POLICY_VIOLATION',
        `Scoped task policy "${basis.policy_id}" does not permit operation "${operation}".`,
        { policy_id: basis.policy_id, operation },
      );
    }
  }
}
