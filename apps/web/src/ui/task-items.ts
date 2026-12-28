import { isFenceClose, matchFenceOpen } from './markdown-blocks';

/** A list item with a checkbox, possibly inside a quote or a nested list. */
const TASK = /^(\s*(?:>\s?)*\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\](\s+)(\S.*?)\s*$/;

export interface TaskItem {
  /** Line of the Markdown it is on. */
  line: number;
  checked: boolean;
  text: string;
}

/** The page's checkboxes in reading order. Ones shown inside code blocks are only text. */
export function taskItems(markdown: string): TaskItem[] {
  const items: TaskItem[] = [];
  let fence: string | null = null;
  markdown.split('\n').forEach((raw, line) => {
    const text = raw.replace(/\r$/, '');
    if (fence) {
      if (isFenceClose(text, fence)) fence = null;
      return;
    }
    const open = matchFenceOpen(text);
    if (open) {
      fence = open.fence;
      return;
    }
    const m = TASK.exec(text);
    if (m) items.push({ line, checked: m[2] !== ' ', text: m[4]! });
  });
  return items;
}

/** The Markdown with one checkbox ticked or cleared and every other character as it was; null when it isn't there. */
export function setTask(markdown: string, index: number, checked: boolean): string | null {
  const item = taskItems(markdown)[index];
  if (!item) return null;
  const lines = markdown.split('\n');
  lines[item.line] = lines[item.line]!.replace(TASK, (full, before: string) =>
    `${before}[${checked ? 'x' : ' '}]${full.slice(before.length + 3)}`,
  );
  return lines.join('\n');
}

/** The commit line for a ticked box, with the item's words as people read them. */
export function describeTaskChange(text: string, checked: boolean): string {
  const plain = text
    .replace(/\[\[(?:[^\]|]+\|)?([^\]|]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`]+/g, '')
    .trim();
  const chars = [...plain];
  const short = chars.length > 80 ? `${chars.slice(0, 79).join('').trimEnd()}…` : plain;
  return `${checked ? 'Checked off' : 'Unchecked'} “${short}”`;
}
