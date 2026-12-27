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
  { id: 'paragraph', kind: 'paragraph', label: 'Paragraph', description: 'Plain editorial prose block', keywords: 'text prose p' },
  // The page's title is its heading 1, so sections start at heading 2 and it comes first.
  { id: 'heading-2', kind: 'heading', level: 2, label: 'Heading 2', description: 'Section header in outline', keywords: 'h2 title section' },
  { id: 'heading-3', kind: 'heading', level: 3, label: 'Heading 3', description: 'Header inside a section', keywords: 'h3 subheading section' },
  { id: 'heading-1', kind: 'heading', level: 1, label: 'Heading 1', description: 'Large section header', keywords: 'h1 title section' },
  { id: 'checklist', kind: 'checklist', label: 'Checklist', description: 'Interactive task items', keywords: 'todo task checkbox check' },
  { id: 'table', kind: 'table', label: 'Decision Table', description: 'Structured comparison grid', keywords: 'table decision matrix grid' },
  { id: 'list', kind: 'list', label: 'Bulleted List', description: 'Items with a bullet', keywords: 'ul list bullets unordered' },
  { id: 'list-ordered', kind: 'list', ordered: true, label: 'Numbered List', description: 'Items in order', keywords: 'ol list numbers ordered steps' },
  { id: 'blockquote', kind: 'blockquote', label: 'Quote', description: 'Quoted text with a bar beside it', keywords: 'quote blockquote cite' },
  { id: 'callout', kind: 'callout', label: 'Callout', description: 'Note, tip, warning or caution box', keywords: 'callout note tip info warning caution important alert admonition' },
  { id: 'toggle', kind: 'toggle', label: 'Toggle', description: 'Title that opens to show more', keywords: 'toggle collapse expand details accordion fold' },
  { id: 'code', kind: 'code', label: 'Code Block', description: 'Syntax container with language', keywords: 'code snippet pre fence' },
  { id: 'mermaid', kind: 'mermaid', label: 'Mermaid diagram', description: 'Live architecture flowchart', keywords: 'mermaid diagram chart flow' },
  { id: 'image', kind: 'image', label: 'Image Upload', description: 'PNG, JPEG, WebP or GIF committed to Git', keywords: 'image img photo screenshot diagram upload' },
  { id: 'human_lock', kind: 'human_lock', label: 'Lock section', description: "AI assistants can't change it (distral:lock)", keywords: 'lock protected human distral' },
  { id: 'divider', kind: 'divider', label: 'Divider', description: 'Subtle horizontal section rule', keywords: 'hr rule divider separator' },
];
