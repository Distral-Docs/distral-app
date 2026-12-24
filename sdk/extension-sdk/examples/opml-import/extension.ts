/**
 * OPML import: turns outlines into pages. The file's title becomes a page, each top-level
 * outline becomes a page under it, and everything below a top-level outline becomes that
 * page's nested list. Shows `key` and `parent_key` in an importer's answer.
 */
import { createExtensionHandler, defineExtension, type ExtensionHandlerOptions, type ImportResponse } from '@distral/extension-sdk';
import { outlineToMarkdown, parseOpml } from './opml.js';

export const manifest = defineExtension({
  api_version: 'distral.extension/v1',
  id: 'example.opml-import',
  name: 'OPML import',
  version: '0.1.0',
  description: 'Imports outlines exported as OPML from OmniOutliner, Workflowy, Dynalist or Logseq.',
  publisher: { name: 'Example' },
  engines: { distral: '>=0.17.0' },
  permissions: ['import:files'],
  runtime: { type: 'http', base_url: process.env.PUBLIC_URL ?? 'http://localhost:4001' },
  contributes: {
    importers: [
      {
        name: 'opml',
        title: 'OPML outlines',
        description: 'Outlines exported as .opml from OmniOutliner, Workflowy, Dynalist or Logseq.',
        file_extensions: ['.opml'],
        max_bytes: 5 * 1024 * 1024,
        endpoint: '/import/opml',
      },
    ],
  },
});

/** Most outlines nest deeper than anyone reads; past this, items are flattened into the list. */
const MAX_PAGES_PER_FILE = 200;

export function createHandler(options: { secret: ExtensionHandlerOptions['secret'] }) {
  return createExtensionHandler({
    manifest,
    secret: options.secret,
    importers: {
      opml: (file) => {
        const opml = parseOpml(new TextDecoder().decode(file.bytes));
        const base = file.filename.replace(/\.opml$/i, '');
        const rootKey = `${base}:root`;
        const documents: ImportResponse['documents'] = [
          {
            filename: `${base}.md`,
            title: opml.title || base,
            key: rootKey,
            markdown: opml.outlines.length ? `Imported from ${file.filename}.` : 'This outline was empty.',
            tags: ['outline'],
            warnings: [],
          },
        ];
        opml.outlines.slice(0, MAX_PAGES_PER_FILE).forEach((node, i) => {
          documents.push({
            filename: `${base}-${i + 1}.md`,
            title: node.text || `Item ${i + 1}`,
            key: `${base}:${i + 1}`,
            parent_key: rootKey,
            markdown: [node.note ?? '', outlineToMarkdown(node.children)].filter(Boolean).join('\n\n'),
            tags: [],
            warnings: [],
          });
        });
        if (opml.outlines.length > MAX_PAGES_PER_FILE) {
          documents[0]!.warnings.push(`Only the first ${MAX_PAGES_PER_FILE} top-level items became pages.`);
        }
        return documents;
      },
    },
  });
}
