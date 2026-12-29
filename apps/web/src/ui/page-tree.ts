import type { PageTreeNode } from '../api';

export interface SidebarNode extends Omit<PageTreeNode, 'children'> {
  children?: SidebarNode[];
  /** On a page that has pages under it: the folder those pages live in. */
  folderPath?: string;
}

/**
 * A page with pages under it is stored as `guides.md` beside a `guides/` folder. In the sidebar it
 * is one page that opens to show the pages under it, so the pair becomes one row, in the folder's place.
 */
export function joinPageFolders(nodes: readonly PageTreeNode[]): SidebarNode[] {
  const pages = new Map<string, PageTreeNode>();
  for (const node of nodes) if (node.type === 'file') pages.set(node.path.replace(/\.md$/, ''), node);
  const joined = new Set<string>();
  for (const node of nodes) if (node.type === 'dir' && pages.has(node.path)) joined.add(node.path);
  const out: SidebarNode[] = [];
  for (const node of nodes) {
    if (node.type === 'file') {
      if (!joined.has(node.path.replace(/\.md$/, ''))) out.push({ ...node, children: undefined });
      continue;
    }
    const children = joinPageFolders(node.children ?? []);
    if (joined.has(node.path)) out.push({ ...pages.get(node.path)!, children, folderPath: node.path });
    else out.push({ ...node, children });
  }
  return out;
}
