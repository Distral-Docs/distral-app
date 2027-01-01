import type { PropertyValue } from '@distral/shared';
import {
  fileImageMarker,
  fileLinkMarker,
  pageLinkMarker,
  type ImportedExport,
  type ImportedPage,
  type ImportIssue,
  type ImportSource,
} from '../model.js';
import { isQuietlyIgnored } from '../plan.js';
import { basename, extname, SourceTree } from '../source-tree.js';
import { childElements, findAllXml, firstChild, parseXml, xmlText, type XmlElement, type XmlNode } from '../xml.js';

/**
 * Confluence XML Space Export importer (`entities.xml` + `exportDescriptor.properties`).
 * Parses Spaces, current Pages (tracking `confluence_version_count`), parent-child hierarchy,
 * Labels, Attachments, Comments, and Storage XHTML macros (including Jira issue macros
 * converted to ```` ```ext:distral.jira/issue ```` blocks).
 */
export const confluenceXmlSource: ImportSource = {
  id: 'confluence-xml',
  label: 'Confluence (XML)',
  hint: 'In Confluence: Space settings, Export space, XML. Give the ZIP it downloads.',
  detect(tree) {
    const { tree: inner } = tree.unwrapped();
    const files = inner.files();
    const hasEntities = files.some((f) => basename(f.path).toLowerCase() === 'entities.xml');
    const hasDescriptor = files.some((f) => basename(f.path).toLowerCase() === 'exportdescriptor.properties');
    if (hasEntities && hasDescriptor) return 0.99;
    if (hasEntities) return 0.94;
    return 0;
  },
  read(input) {
    return readConfluenceXmlExport(input);
  },
};

function parseProperties(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function propValue(obj: XmlElement, name: string): string | undefined {
  for (const child of childElements(obj, 'property')) {
    if (child.attrs.name === name) {
      const txt = xmlText(child).trim();
      return txt || undefined;
    }
  }
  return undefined;
}

function propRefId(obj: XmlElement, name: string): string | undefined {
  for (const child of childElements(obj, 'property')) {
    if (child.attrs.name === name) {
      const idEl = firstChild(child, 'id');
      return idEl ? xmlText(idEl).trim() || undefined : undefined;
    }
  }
  return undefined;
}

function collectionRefIds(obj: XmlElement, name: string): string[] {
  const out: string[] = [];
  for (const col of childElements(obj, 'collection')) {
    if (col.attrs.name !== name) continue;
    for (const el of childElements(col, 'element')) {
      const idEl = firstChild(el, 'id');
      if (idEl) {
        const id = xmlText(idEl).trim();
        if (id) out.push(id);
      }
    }
  }
  return out;
}

function objId(obj: XmlElement): string | undefined {
  const idEl = firstChild(obj, 'id');
  return idEl ? xmlText(idEl).trim() || undefined : undefined;
}

function storageMacroToMarkdown(el: XmlElement): string {
  const macroName = (el.attrs['ac:name'] ?? '').toLowerCase();
  const params: Record<string, string> = {};
  for (const p of childElements(el, 'ac:parameter')) {
    params[p.attrs['ac:name'] ?? ''] = xmlText(p).trim();
  }
  const plainBody = firstChild(el, 'ac:plain-text-body');
  const richBody = firstChild(el, 'ac:rich-text-body');

  if (macroName === 'jira') {
    const key = params.key || params.issueKey || '';
    const server = params.server || '';
    const payload = {
      ...(key ? { key } : {}),
      ...(server ? { server } : {}),
      ...(params.jqlQuery ? { jql: params.jqlQuery } : {}),
    };
    return `\n\`\`\`ext:distral.jira/issue\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n`;
  }
  if (macroName === 'code') {
    const lang = params.language ?? '';
    const body = plainBody ? xmlText(plainBody) : '';
    return `\n\`\`\`${lang}\n${body}\n\`\`\`\n`;
  }
  if (macroName === 'info' || macroName === 'note' || macroName === 'warning' || macroName === 'tip') {
    const kind = macroName === 'warning' ? 'WARNING' : macroName === 'tip' ? 'TIP' : 'NOTE';
    const inner = richBody ? renderStorageNodes(richBody.children).trim() : '';
    const quoted = inner
      .split(/\r?\n/)
      .map((l) => `> ${l}`)
      .join('\n');
    return `\n> [!${kind}]\n${quoted}\n`;
  }
  if (macroName === 'expand') {
    const title = params.title || 'Details';
    const inner = richBody ? renderStorageNodes(richBody.children).trim() : '';
    return `\n<details><summary>${title}</summary>\n\n${inner}\n\n</details>\n`;
  }
  if (macroName === 'toc') return '';
  if (richBody) return `\n${renderStorageNodes(richBody.children)}\n`;
  if (plainBody) return `\n${xmlText(plainBody)}\n`;
  return '';
}

function renderStorageNodes(
  nodes: XmlNode[],
  resolvePage?: (title: string, spaceKey?: string) => string | undefined,
  resolveAttachment?: (filename: string) => string | undefined,
): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      out += node;
      continue;
    }
    const name = node.name.toLowerCase();
    const inner = () => renderStorageNodes(node.children, resolvePage, resolveAttachment);

    if (name === 'ac:structured-macro') {
      out += storageMacroToMarkdown(node);
      continue;
    }
    if (name === 'ac:link') {
      const pageRef = firstChild(node, 'ri:page');
      const attRef = firstChild(node, 'ri:attachment');
      const linkBody = firstChild(node, 'ac:plain-text-link-body') ?? firstChild(node, 'ac:link-body');
      const label = linkBody ? xmlText(linkBody).trim() : undefined;
      if (pageRef) {
        const targetTitle = pageRef.attrs['ri:content-title'] ?? '';
        const spaceKey = pageRef.attrs['ri:space-key'];
        const key = resolvePage?.(targetTitle, spaceKey);
        if (key) {
          out += pageLinkMarker(key, label || targetTitle);
        } else {
          out += label || targetTitle;
        }
        continue;
      }
      if (attRef) {
        const filename = attRef.attrs['ri:filename'] ?? '';
        const src = resolveAttachment?.(filename);
        out += src ? fileLinkMarker(src, label || filename) : label || filename;
        continue;
      }
      out += inner();
      continue;
    }
    if (name === 'ac:image') {
      const attRef = firstChild(node, 'ri:attachment');
      const urlRef = firstChild(node, 'ri:url');
      if (attRef) {
        const filename = attRef.attrs['ri:filename'] ?? '';
        const src = resolveAttachment?.(filename);
        out += src ? fileImageMarker(src, filename) : `![${filename}]()`;
        continue;
      }
      if (urlRef?.attrs['ri:value']) {
        out += `![](${urlRef.attrs['ri:value']})`;
        continue;
      }
      continue;
    }
    if (/^h[1-6]$/.test(name)) {
      const level = Number(name[1]);
      out += `\n${'#'.repeat(level)} ${inner().trim()}\n\n`;
      continue;
    }
    if (name === 'p') {
      const text = inner().trim();
      if (text) out += `${text}\n\n`;
      continue;
    }
    if (name === 'br') {
      out += '\n';
      continue;
    }
    if (name === 'strong' || name === 'b') {
      out += `**${inner()}**`;
      continue;
    }
    if (name === 'em' || name === 'i') {
      out += `*${inner()}*`;
      continue;
    }
    if (name === 'code') {
      out += `\`${inner()}\``;
      continue;
    }
    if (name === 'pre') {
      out += `\n\`\`\`\n${xmlText(node)}\n\`\`\`\n\n`;
      continue;
    }
    if (name === 'a') {
      const href = node.attrs.href ?? '';
      out += href ? `[${inner() || href}](${href})` : inner();
      continue;
    }
    if (name === 'li') {
      out += `- ${inner().trim()}\n`;
      continue;
    }
    if (name === 'ul' || name === 'ol') {
      out += `\n${inner()}\n`;
      continue;
    }
    if (name === 'table') {
      const rows = findAllXml(node, 'tr');
      if (rows.length > 0) {
        const matrix = rows.map((tr) =>
          [...childElements(tr, 'th'), ...childElements(tr, 'td')].map((cell) =>
            renderStorageNodes(cell.children, resolvePage, resolveAttachment).replace(/\s+/g, ' ').trim(),
          ),
        );
        const header = matrix[0]!;
        if (header.length > 0) {
          out += `\n| ${header.join(' | ')} |\n| ${header.map(() => '---').join(' | ')} |\n`;
          for (const r of matrix.slice(1)) {
            out += `| ${header.map((_, idx) => r[idx] ?? '').join(' | ')} |\n`;
          }
          out += '\n';
          continue;
        }
      }
    }
    if (name === 'blockquote') {
      const text = inner().trim();
      out += `\n${text.split(/\r?\n/).map((l) => `> ${l}`).join('\n')}\n\n`;
      continue;
    }
    out += inner();
  }
  return out;
}

function convertConfluenceStorageToMarkdown(
  storageHtml: string,
  resolvePage: (title: string, spaceKey?: string) => string | undefined,
  resolveAttachment: (filename: string) => string | undefined,
): string {
  if (!storageHtml.trim()) return '';
  const doc = parseXml(`<root>${storageHtml}</root>`);
  const rootEl = firstChild(doc, 'root') ?? doc;
  return renderStorageNodes(rootEl.children, resolvePage, resolveAttachment)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function readConfluenceXmlExport(input: SourceTree): ImportedExport {
  const { tree } = input.unwrapped();
  const issues: ImportIssue[] = [];
  const files = tree.files().filter((f) => !isQuietlyIgnored(f.path));
  const entitiesFile = files.find((f) => basename(f.path).toLowerCase() === 'entities.xml');
  if (!entitiesFile) {
    return {
      source: confluenceXmlSource.id,
      sourceLabel: confluenceXmlSource.label,
      pages: [],
      files: tree,
      issues: [{ kind: 'warning', sourcePath: '', message: 'No entities.xml found in Confluence XML export.' }],
    };
  }

  const descriptorFile = files.find((f) => basename(f.path).toLowerCase() === 'exportdescriptor.properties');
  const descriptor = descriptorFile ? parseProperties(Buffer.from(descriptorFile.data).toString('utf8')) : {};
  const doc = parseXml(Buffer.from(entitiesFile.data).toString('utf8'));
  const objects = findAllXml(doc, 'object');

  const spaces = new Map<string, { key: string; name?: string }>();
  const users = new Map<string, string>();
  const bodyById = new Map<string, string>();
  const labelsById = new Map<string, string>();
  const labellings = new Map<string, string[]>();
  const attachmentsByPage = new Map<string, Array<{ id: string; title: string; version: string }>>();
  const commentObjs: XmlElement[] = [];
  const pagesRaw: XmlElement[] = [];
  const versionsByOriginal = new Map<string, number>();

  for (const obj of objects) {
    const cls = obj.attrs.class ?? '';
    const id = objId(obj);
    if (!id) continue;

    if (cls === 'Space') {
      const key = propValue(obj, 'key') ?? descriptor.spaceKey ?? id;
      spaces.set(id, { key, name: propValue(obj, 'name') });
    } else if (cls === 'ConfluenceUserImpl') {
      const name = propValue(obj, 'lowerName') ?? propValue(obj, 'name') ?? id;
      users.set(id, name);
    } else if (cls === 'BodyContent') {
      bodyById.set(id, propValue(obj, 'body') ?? '');
    } else if (cls === 'Label') {
      const name = propValue(obj, 'name');
      if (name) labelsById.set(id, name);
    } else if (cls === 'Labelling') {
      const labelId = propRefId(obj, 'label');
      const contentId = propRefId(obj, 'content');
      if (labelId && contentId) {
        const list = labellings.get(contentId) ?? [];
        list.push(labelId);
        labellings.set(contentId, list);
      }
    } else if (cls === 'Attachment') {
      if ((propValue(obj, 'contentStatus') ?? 'current') !== 'current') continue;
      const containerId = propRefId(obj, 'containerContent');
      const title = propValue(obj, 'title') ?? '';
      const version = propValue(obj, 'version') ?? '1';
      if (containerId && title) {
        const list = attachmentsByPage.get(containerId) ?? [];
        list.push({ id, title, version });
        attachmentsByPage.set(containerId, list);
      }
    } else if (cls === 'Comment') {
      if ((propValue(obj, 'contentStatus') ?? 'current') === 'current') commentObjs.push(obj);
    } else if (cls === 'Page') {
      const original = propRefId(obj, 'originalVersion');
      if (original) versionsByOriginal.set(original, (versionsByOriginal.get(original) ?? 0) + 1);
      pagesRaw.push(obj);
    }
  }

  // Second pass resolves comments now that all BodyContent objects are loaded.
  const commentsByPage = new Map<string, Array<{ author: string; createdAt?: string; body: string }>>();
  for (const obj of commentObjs) {
    const containerId = propRefId(obj, 'containerContent');
    const bodyId = collectionRefIds(obj, 'bodyContents')[0];
    const creatorId = propRefId(obj, 'creator');
    const createdAt = propValue(obj, 'creationDate');
    if (!containerId || !bodyId) continue;
    const text = convertConfluenceStorageToMarkdown(bodyById.get(bodyId) ?? '', () => undefined, () => undefined);
    if (!text) continue;
    const list = commentsByPage.get(containerId) ?? [];
    list.push({ author: (creatorId && users.get(creatorId)) || 'confluence', createdAt, body: text });
    commentsByPage.set(containerId, list);
  }

  const currentPages = pagesRaw.filter((obj) => (propValue(obj, 'contentStatus') ?? 'current') === 'current');
  const currentIds = new Set(currentPages.map((p) => objId(p)!));
  const titleToKey = new Map<string, string>();
  for (const p of currentPages) {
    const id = objId(p)!;
    const title = propValue(p, 'title') ?? '';
    const spaceId = propRefId(p, 'space');
    const spaceKey = (spaceId && spaces.get(spaceId)?.key) ?? descriptor.spaceKey ?? '';
    if (title) {
      titleToKey.set(title.toLowerCase(), id);
      if (spaceKey) titleToKey.set(`${spaceKey.toLowerCase()}:${title.toLowerCase()}`, id);
    }
  }

  const consumed: string[] = [entitiesFile.path];
  if (descriptorFile) consumed.push(descriptorFile.path);
  const fileNames = new Map<string, string>();

  const pages: ImportedPage[] = [];
  for (const obj of currentPages) {
    const id = objId(obj)!;
    const title = propValue(obj, 'title') ?? `Page ${id}`;
    const parentId = propRefId(obj, 'parent');
    const spaceId = propRefId(obj, 'space');
    const spaceKey = (spaceId && spaces.get(spaceId)?.key) ?? descriptor.spaceKey ?? undefined;
    const bodyId = collectionRefIds(obj, 'bodyContents')[0];
    const storageHtml = bodyId ? bodyById.get(bodyId) ?? '' : '';
    const createdAt = propValue(obj, 'creationDate');
    const updatedAt = propValue(obj, 'lastModificationDate') ?? createdAt;
    const creatorId = propRefId(obj, 'creator');
    const author = creatorId ? users.get(creatorId) : undefined;
    const pos = Number.parseInt(propValue(obj, 'position') ?? '', 10);
    const versionCount = (versionsByOriginal.get(id) ?? 0) + 1;

    const tags = (labellings.get(id) ?? [])
      .map((lid) => labelsById.get(lid))
      .filter((t): t is string => Boolean(t));

    const pageAttachments = attachmentsByPage.get(id) ?? [];
    const attachmentPaths = new Map<string, string>();
    for (const att of pageAttachments) {
      const match = files.find((f) => {
        const norm = f.path.replace(/\\/g, '/');
        return (
          norm.includes(`attachments/${id}/${att.id}/`) ||
          norm.endsWith(`attachments/${id}/${att.title}`)
        );
      });
      if (match && extname(match.path) !== '.xml') {
        attachmentPaths.set(att.title.toLowerCase(), match.path);
        fileNames.set(match.path, att.title);
      }
    }

    const resolvePage = (targetTitle: string, targetSpace?: string): string | undefined => {
      if (targetSpace) {
        const scoped = titleToKey.get(`${targetSpace.toLowerCase()}:${targetTitle.toLowerCase()}`);
        if (scoped) return scoped;
      }
      return titleToKey.get(targetTitle.toLowerCase());
    };
    const resolveAttachment = (filename: string): string | undefined =>
      attachmentPaths.get(filename.toLowerCase());

    let body = convertConfluenceStorageToMarkdown(storageHtml, resolvePage, resolveAttachment);
    const pageComments = commentsByPage.get(id) ?? [];
    if (pageComments.length > 0) {
      const commentLines = [
        '',
        '## Imported Comments',
        '',
        ...pageComments.map((c) => `- **${c.author}**${c.createdAt ? ` (${c.createdAt})` : ''}: ${c.body.replace(/\r?\n/g, ' ')}`),
      ];
      body = `${body}${body ? '\n' : ''}${commentLines.join('\n')}`;
    }

    const properties: Record<string, PropertyValue> = {
      confluence_page_id: id,
      confluence_version_count: versionCount,
      ...(spaceKey ? { confluence_space_key: spaceKey } : {}),
    };

    pages.push({
      key: id,
      sourcePath: `entities.xml#Page/${id}`,
      title,
      body,
      ...(parentId && currentIds.has(parentId) ? { parentKey: parentId } : {}),
      ...(Number.isFinite(pos) ? { order: pos } : {}),
      tags,
      properties,
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(author ? { author } : {}),
    });
  }

  return {
    source: confluenceXmlSource.id,
    sourceLabel: confluenceXmlSource.label,
    pages,
    files: tree,
    fileNames,
    consumed,
    issues,
  };
}
