import { describe, expect, it } from 'vitest';
import type { PageTreeNode } from '../src/api';
import { joinPageFolders } from '../src/ui/page-tree';

const file = (path: string, title = path): PageTreeNode => ({
  type: 'file',
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  title,
});
const dir = (path: string, children: PageTreeNode[]): PageTreeNode => ({
  type: 'dir',
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  children,
});

describe('joinPageFolders', () => {
  it('makes one row of a page and the folder that holds the pages under it', () => {
    const rows = joinPageFolders([
      dir('wiki/default', [
        dir('wiki/default/guides', [
          dir('wiki/default/guides/setup', [file('wiki/default/guides/setup/mac.md')]),
          file('wiki/default/guides/setup.md', 'Setup'),
        ]),
        file('wiki/default/guides.md', 'Guides'),
        file('wiki/default/notes.md', 'Notes'),
      ]),
    ]);
    expect(rows).toHaveLength(1);
    const [guides, notes] = rows[0]!.children!;
    expect(rows[0]!.children).toHaveLength(2);
    expect(guides).toMatchObject({ type: 'file', title: 'Guides', path: 'wiki/default/guides.md', folderPath: 'wiki/default/guides' });
    expect(guides!.children).toHaveLength(1);
    expect(guides!.children![0]).toMatchObject({ title: 'Setup', folderPath: 'wiki/default/guides/setup' });
    expect(notes!.folderPath).toBeUndefined();
  });

  it('leaves a folder with no page of its own, and a page with no folder, as they are', () => {
    const rows = joinPageFolders([dir('wiki/a', [file('wiki/a/one.md')]), file('wiki/b.md')]);
    expect(rows.map((r) => [r.type, r.folderPath])).toEqual([['dir', undefined], ['file', undefined]]);
  });
});
