import type { DocBlockKind, HeadingLevel } from './markdown-blocks';

/** A block the "/" menu can insert. */
export interface SlashOption {
  /** Tells options apart: several can make the same kind of block (heading 1, 2 and 3). */
  id: string;
  kind: DocBlockKind;
  label: string;
  description: string;
  keywords: string;
  /** For an extension's block: a code block preset to its `ext:` fence and starting source. */
  preset?: { language: string; code: string };
  /** For a heading. */
  level?: HeadingLevel;
  /** For a list: numbered instead of bulleted. */
  ordered?: boolean;
}

export const SLASH_OPTIONS: SlashOption[] = [
  { id: 'paragraph', kind: 'paragraph', label: 'Text', description: 'Plain paragraph', keywords: 'text prose p paragraph' },
  // The page's title is its heading 1, so sections start at heading 2 and it comes first.
  { id: 'heading-2', kind: 'heading', level: 2, label: 'Heading 2', description: 'Section title', keywords: 'h2 title section' },
  { id: 'heading-3', kind: 'heading', level: 3, label: 'Heading 3', description: 'Title inside a section', keywords: 'h3 subheading section' },
  { id: 'heading-1', kind: 'heading', level: 1, label: 'Heading 1', description: 'The largest title', keywords: 'h1 title section' },
  { id: 'checklist', kind: 'checklist', label: 'To-do list', description: 'Tasks you can tick off', keywords: 'todo task checkbox check checklist' },
  { id: 'table', kind: 'table', label: 'Table', description: 'Rows and columns', keywords: 'table decision matrix grid' },
  { id: 'list', kind: 'list', label: 'Bulleted List', description: 'Items with a bullet', keywords: 'ul list bullets unordered' },
  { id: 'list-ordered', kind: 'list', ordered: true, label: 'Numbered List', description: 'Items in order', keywords: 'ol list numbers ordered steps' },
  { id: 'blockquote', kind: 'blockquote', label: 'Quote', description: 'Quoted text with a bar beside it', keywords: 'quote blockquote cite' },
  { id: 'callout', kind: 'callout', label: 'Callout', description: 'Note, tip, warning or caution box', keywords: 'callout note tip info warning caution important alert admonition' },
  { id: 'toggle', kind: 'toggle', label: 'Toggle', description: 'Title that opens to show more', keywords: 'toggle collapse expand details accordion fold' },
  { id: 'code', kind: 'code', label: 'Code', description: 'Code with its language highlighted', keywords: 'code snippet pre fence' },
  { id: 'mermaid', kind: 'mermaid', label: 'Diagram', description: 'Flowchart drawn from text (Mermaid)', keywords: 'mermaid diagram chart flow' },
  { id: 'image', kind: 'image', label: 'Image', description: 'Upload a PNG, JPEG, WebP or GIF', keywords: 'image img photo screenshot diagram upload' },
  { id: 'human_lock', kind: 'human_lock', label: 'Lock section', description: "AI assistants can't change it", keywords: 'lock protected human distral' },
  { id: 'divider', kind: 'divider', label: 'Divider', description: 'Line between sections', keywords: 'hr rule divider separator' },
];
