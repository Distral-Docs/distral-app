import type { PropertyValue } from '@distral/shared';
import {
  barePageLinkMarker,
  fileImageMarker,
  fileLinkMarker,
  pageLinkMarker,
  type ImportedExport,
  type ImportedPage,
  type ImportIssue,
  type ImportSource,
} from '../model.js';
import { replaceMarkdownLinks, transformProse } from '../markdown-scan.js';
import { isQuietlyIgnored } from '../plan.js';
import { basename, SourceTree } from '../source-tree.js';
import { droppedMacroMessages, storageToMarkdown, type PageTitleRef } from '../storage-format.js';
import { childElements, findXml, firstChild, parseXml, xmlText, type XmlElement } from '../xml.js';

/**
 * Confluence space exports in XML (Space settings → Export space → XML), from
 * Confluence Cloud and Data Center:
 *
 * - `entities.xml` holds every object of the space: pages with each of their old
 *   versions, drafts and deleted pages, their bodies in storage format, labels,
 *   comments, users and attachments. Only the current version of a published
 *   page is imported.
 * - `attachments/<page>/<attachment>/<version>` holds the files, without their
 *   names; `entities.xml` has those.
 */
export const confluenceXmlSource: ImportSource = {
  id: 'confluence-xml',
  label: 'Confluence (XML)',
  hint: 'In Confluence: Space settings, Export space, XML. Give the ZIP it downloads.',
  detect(tree) {
    const names = new Set(tree.unwrapped().tree.files().map((f) => basename(f.path).toLowerCase()));
    if (names.has(ENTITIES) && names.has(DESCRIPTOR)) return 0.99;
    // A file another tool named the same way says so less surely.
    return names.has(DESCRIPTOR) ? 0.9 : names.has(ENTITIES) ? 0.6 : 0;
  },
  read: readConfluenceXml,
};

const ENTITIES = 'entities.xml';
const DESCRIPTOR = 'exportdescriptor.properties';

/** Stand-ins for links while a page is turned into Markdown, before they become markers. */
const PAGE_LINK = '/distral-import-page/';
const FILE_LINK = '/distral-import-file/';

interface StoredFile {
  path: string;
  name: string;
}

async function readConfluenceXml(input: SourceTree): Promise<ImportedExport> {
  const { tree } = input.unwrapped();
  const files = tree.files().filter((f) => !isQuietlyIgnored(f.path));
  const entitiesFile = files.find((f) => basename(f.path).toLowerCase() === ENTITIES);
  const consumed = files.filter((f) => [ENTITIES, DESCRIPTOR].includes(basename(f.path).toLowerCase())).map((f) => f.path);
  const issues: ImportIssue[] = [];
  const result = { source: 'confluence-xml', sourceLabel: 'Confluence', files: tree, keepFiles: true, consumed, issues };
  const doc = entitiesFile ? parseXml(tree.text(entitiesFile.path)!) : undefined;
  const list = doc && findXml(doc, 'hibernate-generic');
  if (!list) {
    issues.push({
      kind: 'warning',
      message: entitiesFile
        ? 'entities.xml could not be read, so no page was imported.'
        : 'entities.xml is missing or too large to read, so no page was imported. Export the space as HTML, or export fewer pages.',
    });
    return { ...result, pages: [] };
  }

  const byClass = new Map<string, Map<string, XmlElement>>();
  for (const obj of childElements(list, 'object')) {
    const id = idOf(obj);
    if (!id) continue;
    const cls = obj.attrs.class ?? '';
    const objects = byClass.get(cls) ?? new Map<string, XmlElement>();
    objects.set(id, obj);
    byClass.set(cls, objects);
  }
  const all = (cls: string) => byClass.get(cls) ?? new Map<string, XmlElement>();

  // ---- Lookups -----------------------------------------------------------------------------
  const spaceKeys = new Map([...all('Space')].map(([id, obj]) => [id, value(obj, 'key') ?? id]));
  const spaceOf = (page: XmlElement) => spaceKeys.get(ref(page, 'space') ?? '') ?? '';
  const personName = (id: string | undefined): string | undefined => {
    const name = id ? value(all('ConfluenceUserImpl').get(id), 'name') : undefined;
    // Cloud exports replace names with long account ids, which say nothing to a reader.
    return name && !/^(?:\d+:)?[0-9a-f-]{20,}$/i.test(name) ? name : undefined;
  };
  const bodies = new Map<string, string>();
  for (const obj of all('BodyContent').values()) {
    const owner = ref(obj, 'content');
    if (owner) bodies.set(owner, value(obj, 'body') ?? '');
  }
  const bodyOf = (id: string, obj: XmlElement): string => {
    const listed = refs(obj, 'bodyContents')[0];
    const body = (listed && value(all('BodyContent').get(listed), 'body')) || bodies.get(id) || '';
    // A CDATA section can't hold another one's end, so Confluence writes it with a space.
    return body.replaceAll(']] >', ']]>');
  };
  const labels = new Map<string, Set<string>>();
  for (const obj of all('Labelling').values()) {
    const name = value(all('Label').get(ref(obj, 'label') ?? ''), 'name');
    const owner = ref(obj, 'content');
    if (name && owner) labels.set(owner, (labels.get(owner) ?? new Set()).add(name));
  }

  // ---- Which pages -------------------------------------------------------------------------
  const pages = new Map<string, XmlElement>();
  const versions = new Map<string, number>();
  const left = { drafts: 0, deleted: 0 };
  for (const [id, obj] of all('Page')) {
    const original = ref(obj, 'originalVersion') ?? value(obj, 'originalVersionId');
    const status = value(obj, 'contentStatus')?.toLowerCase() ?? 'current';
    if (original) versions.set(original, (versions.get(original) ?? 0) + 1);
    else if (status === 'current') pages.set(id, obj);
    else if (status === 'draft') left.drafts += 1;
    else if (status === 'deleted' || status === 'trashed') left.deleted += 1;
  }
  const blogs = [...all('BlogPost').values()].filter(isCurrent).length;
  for (const [count, what] of [
    [left.drafts, 'unpublished draft'],
    [left.deleted, 'deleted page'],
    [blogs, 'blog post'],
  ] as const) {
    if (count) issues.push({ kind: 'info', message: `${count} ${what}${count === 1 ? ' was' : 's were'} left out.` });
  }
  const idByTitle = new Map<string, string>();
  const titleKey = (title: string, space: string) => `${space.toLowerCase()}:${title.toLowerCase()}`;
  for (const [id, obj] of pages) idByTitle.set(titleKey(value(obj, 'title') ?? '', spaceOf(obj)), id);

  // ---- Files and comments ------------------------------------------------------------------
  const stored = new Map<string, Array<{ path: string; version: number }>>();
  for (const { path } of files) {
    const m = path.match(/(?:^|\/)attachments\/([^/]+)\/([^/]+)\/(\d+)$/);
    if (!m) continue;
    const key = `${m[1]}/${m[2]}`;
    stored.set(key, [...(stored.get(key) ?? []), { path, version: Number(m[3]) }]);
  }
  const attachments = new Map<string, Map<string, StoredFile>>();
  for (const [id, obj] of all('Attachment')) {
    if (!isCurrent(obj)) continue;
    const owner = ref(obj, 'containerContent') ?? ref(obj, 'content');
    const name = value(obj, 'title') ?? value(obj, 'fileName');
    if (!owner || !name || !pages.has(owner)) continue;
    const copies = (stored.get(`${owner}/${id}`) ?? []).sort((a, b) => b.version - a.version);
    const version = Number(value(obj, 'version') ?? value(obj, 'attachmentVersion'));
    const file = copies.find((c) => c.version === version) ?? copies[0];
    if (!file) {
      issues.push({ kind: 'warning', sourcePath: value(pages.get(owner), 'title'), message: `"${name}" is attached to this page but wasn't in the export.` });
      continue;
    }
    for (const old of copies) if (old !== file) consumed.push(old.path);
    const own = attachments.get(owner) ?? new Map<string, StoredFile>();
    own.set(name.toLowerCase(), { path: file.path, name });
    attachments.set(owner, own);
  }
  const fileNames = new Map([...attachments.values()].flatMap((own) => [...own.values()].map((f) => [f.path, f.name] as const)));
  const comments = new Map<string, Array<{ id: string; obj: XmlElement }>>();
  for (const [id, obj] of all('Comment')) {
    const owner = ref(obj, 'containerContent') ?? ref(obj, 'page');
    if (owner && isCurrent(obj)) comments.set(owner, [...(comments.get(owner) ?? []), { id, obj }]);
  }

  // ---- Pages -------------------------------------------------------------------------------
  const out: ImportedPage[] = [];
  for (const [id, obj] of pages) {
    const title = value(obj, 'title') ?? `Page ${id}`;
    const space = spaceOf(obj);
    const macros = new Map<string, number>();
    const linked: StoredFile[] = [];
    const findPage = (page: PageTitleRef) => idByTitle.get(titleKey(page.title, page.space ?? space));
    const findFile = (name: string, on?: PageTitleRef): string | undefined => {
      const file = attachments.get((on ? findPage(on) : id) ?? '')?.get(name.toLowerCase());
      return file && `${FILE_LINK}${linked.push(file) - 1}`;
    };
    const convert = async (body: string): Promise<string> => {
      const markdown = await storageToMarkdown(body, {
        pageLink: (target, inSpace) => {
          const found = findPage({ title: target, space: inSpace });
          return found && `${PAGE_LINK}${encodeURIComponent(found)}`;
        },
        image: async (name, on) => {
          const src = findFile(name, on);
          if (src) return { src };
          issues.push({ kind: 'warning', sourcePath: title, message: `The image ${name} wasn't in the export, so it was left out.` });
          return { missing: `Image not imported: ${name}` };
        },
        file: findFile,
        jiraIssue: (key) => key,
        macros,
      });
      return transformProse(markdown, (prose) =>
        replaceMarkdownLinks(prose, (link) => {
          if (link.target.startsWith(PAGE_LINK)) {
            const key = decodeURIComponent(link.target.slice(PAGE_LINK.length));
            const inTable = prose.slice(prose.lastIndexOf('\n', link.index) + 1, link.index).startsWith('|');
            return inTable ? barePageLinkMarker(key) : pageLinkMarker(key, link.label);
          }
          const file = link.target.startsWith(FILE_LINK) ? linked[Number(link.target.slice(FILE_LINK.length))] : undefined;
          if (!file) return undefined;
          return link.image ? fileImageMarker(file.path, link.label) : fileLinkMarker(file.path, link.label || file.name);
        }),
      );
    };

    let body = await convert(bodyOf(id, obj));
    const unused = [...(attachments.get(id)?.values() ?? [])].filter((f) => !linked.some((l) => l.path === f.path));
    if (unused.length) body += `\n\n## Attachments\n\n${unused.map((f) => `- ${fileLinkMarker(f.path, f.name)}`).join('\n')}`;
    const notes: string[] = [];
    const ofPage = (comments.get(id) ?? []).sort((a, b) => (date(a.obj, 'creationDate') ?? '').localeCompare(date(b.obj, 'creationDate') ?? ''));
    for (const c of ofPage) {
      const text = (await convert(bodyOf(c.id, c.obj))).trim();
      const when = date(c.obj, 'creationDate')?.slice(0, 10);
      const who = personName(ref(c.obj, 'creator')) ?? 'Someone';
      if (text) notes.push(`- **${who}**${when ? ` on ${when}` : ''}: ${text.replace(/\n/g, '\n  ')}`);
    }
    if (notes.length) body += `\n\n## Comments in Confluence\n\n${notes.join('\n')}`;
    for (const message of droppedMacroMessages(macros)) issues.push({ kind: 'warning', sourcePath: title, message });

    const parentKey = ref(obj, 'parent');
    const order = Number.parseInt(value(obj, 'position') ?? '', 10);
    const createdAt = date(obj, 'creationDate');
    const updatedAt = date(obj, 'lastModificationDate');
    const creator = personName(ref(obj, 'creator'));
    const editor = personName(ref(obj, 'lastModifier')) ?? creator;
    const properties: Record<string, PropertyValue> = {
      confluence_page_id: id,
      confluence_version: Number(value(obj, 'version')) || (versions.get(id) ?? 0) + 1,
      ...(space ? { confluence_space: space } : {}),
      ...(creator && creator !== editor ? { source_created_by: creator } : {}),
    };
    out.push({
      key: id,
      sourcePath: title,
      title,
      body,
      ...(parentKey ? { parentKey } : {}),
      ...(Number.isFinite(order) ? { order } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(editor ? { author: editor.slice(0, 120) } : {}),
      ...(labels.has(id) ? { tags: [...labels.get(id)!] } : {}),
      properties,
    });
  }
  if (!out.length) issues.push({ kind: 'warning', message: 'No Confluence pages were found in this export.' });
  return { ...result, pages: out, fileNames };
}

/** An old version points at the page or file it was a version of. */
function isCurrent(obj: XmlElement): boolean {
  return !ref(obj, 'originalVersion') && !value(obj, 'originalVersionId') && (value(obj, 'contentStatus')?.toLowerCase() ?? 'current') === 'current';
}

function idOf(el: XmlElement): string | undefined {
  const id = firstChild(el, 'id');
  return (id && xmlText(id).trim()) || undefined;
}

function property(obj: XmlElement | undefined, name: string): XmlElement | undefined {
  return obj && childElements(obj, 'property').find((p) => p.attrs.name === name);
}

/** A plain value, such as a title. */
function value(obj: XmlElement | undefined, name: string): string | undefined {
  const prop = property(obj, name);
  return (prop && !firstChild(prop, 'id') && xmlText(prop).trim()) || undefined;
}

/** The id of another object, such as a page's parent. */
function ref(obj: XmlElement, name: string): string | undefined {
  const prop = property(obj, name);
  return prop && idOf(prop);
}

function refs(obj: XmlElement, name: string): string[] {
  const collection = childElements(obj, 'collection').find((c) => c.attrs.name === name);
  return collection ? childElements(collection, 'element').flatMap((el) => idOf(el) ?? []) : [];
}

/** Confluence writes `2024-01-15 10:20:30.123`, without a time zone; it's read as UTC. */
function date(obj: XmlElement, name: string): string | undefined {
  const m = value(obj, name)?.match(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)/);
  return m ? `${m[1]}T${m[2]}.000Z` : undefined;
}
