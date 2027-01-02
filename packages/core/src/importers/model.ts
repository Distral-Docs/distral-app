import type { PageType, PropertyValue } from '@distral/shared';
import type { SourceTree } from './source-tree.js';

/**
 * What every importer produces: the pages of an export, in Markdown, with the
 * links between them and to their files written as markers the planner
 * resolves. Keeping one shape for every tool means hierarchy, link rewriting,
 * images and the report are written once, and a new source (or an extension)
 * only has to read its own format.
 *
 * Markers in `body`:
 *
 * - `[[distral-import:page:<key>]]` or `[[distral-import:page:<key>|label]]`:
 *   a link to another page of the same export, by its key.
 * - `[[distral-import:bare:<key>]]`: the same, written as `[[path]]` with no
 *   label, for table cells.
 * - `![alt](distral-import:file:<key>)`: an image, by the path of its file in
 *   the export.
 * - `[label](distral-import:file:<key>)`: a link to a file in the export, such
 *   as a PDF.
 *
 * Keys are URI-encoded inside markers, so any path works.
 */

export interface ImportedPage {
  /** Unique within the export. Usually the source path. */
  key: string;
  /** Where the page came from inside the export, for the report. */
  sourcePath: string;
  title: string;
  /** Markdown body without frontmatter or a leading title heading. */
  body: string;
  /** The page this one sits under in the source tool. */
  parentKey?: string;
  /**
   * Folders between the page and its parent (or the top of the import, when
   * it has no parent), such as Obsidian folders without a folder note.
   */
  folders?: string[];
  /** Sort order among siblings, when the source tool has one. */
  order?: number;
  createdAt?: string;
  updatedAt?: string;
  /** Who last edited the page in the source tool, as the tool names them. */
  author?: string;
  /** Link to the page in the source tool. */
  sourceUrl?: string;
  tags?: string[];
  properties?: Record<string, PropertyValue>;
  pageType?: PageType;
}

export type ImportIssueKind =
  /** A file that wasn't imported at all. */
  | 'skipped'
  /** Something inside a page that couldn't come along as it was. */
  | 'warning'
  /** Context the person may want, not a loss. */
  | 'info';

export interface ImportIssue {
  kind: ImportIssueKind;
  /** File in the export the issue is about. */
  sourcePath?: string;
  message: string;
}

export interface ImportedExport {
  /** Importer id, e.g. `markdown`, `notion`. */
  source: string;
  /** Name of the source tool, for people. */
  sourceLabel: string;
  pages: ImportedPage[];
  /** The export's files, so images and attachments can be found by key. */
  files: SourceTree;
  /** Names of files whose path in the export doesn't say, such as Confluence's `attachments/100/30/1`. */
  fileNames?: ReadonlyMap<string, string>;
  /** Bring attached documents along too, and not only images. */
  keepFiles?: boolean;
  /** Files the importer read that aren't pages or images, such as database CSVs: not reported as left out. */
  consumed?: string[];
  issues: ImportIssue[];
}

export interface ImportSourceOptions {
  /** Name to give the top level when the export has one wrapping folder. */
  rootTitle?: string;
}

/**
 * One tool an import can read. `detect` scores how sure the importer is that
 * a tree is its format (0 to 1), so "auto" can pick; `read` does the work.
 */
export interface ImportSource {
  id: string;
  label: string;
  /** What to export from the tool, in one line for the import screen. */
  hint: string;
  detect(tree: SourceTree): number;
  read(tree: SourceTree, options?: ImportSourceOptions): ImportedExport | Promise<ImportedExport>;
}

const PAGE_MARKER = 'distral-import:page:';
const BARE_PAGE_MARKER = 'distral-import:bare:';
const FILE_MARKER = 'distral-import:file:';

export function pageLinkMarker(key: string, label?: string): string {
  const target = `${PAGE_MARKER}${encodeURIComponent(key)}`;
  const clean = label?.replace(/[\]|\n]+/g, ' ').trim();
  return clean ? `[[${target}|${clean}]]` : `[[${target}]]`;
}

/**
 * A page link that shows the page's title without a `|label`, for places where a `|`
 * would break the Markdown, such as a table cell.
 */
export function barePageLinkMarker(key: string): string {
  return `[[${BARE_PAGE_MARKER}${encodeURIComponent(key)}]]`;
}

export function fileImageMarker(key: string, alt: string): string {
  return `![${escapeLinkText(alt)}](${FILE_MARKER}${encodeURIComponent(key)})`;
}

export function fileLinkMarker(key: string, label: string): string {
  return `[${escapeLinkText(label) || 'file'}](${FILE_MARKER}${encodeURIComponent(key)})`;
}

function escapeLinkText(text: string): string {
  return text.replace(/\n+/g, ' ').replace(/([\[\]\\])/g, '\\$1').trim();
}

export const MARKERS = { page: PAGE_MARKER, barePage: BARE_PAGE_MARKER, file: FILE_MARKER } as const;
