/** The emoji people give a callout, and the kind of callout it reads as here. Anything else is a note. */
const KIND_OF_EMOJI: ReadonlyArray<[string, string]> = [
  ['💡', 'tip'],
  ['⚠', 'warning'],
  ['🚨', 'caution'],
  ['🛑', 'caution'],
  ['⛔', 'caution'],
  ['❗', 'important'],
  ['‼', 'important'],
];

/** A callout from another tool, as one of Distral's: a quote that starts with its kind. */
export function calloutMarkdown(markdown: string): string {
  let text = markdown.trim();
  const match = KIND_OF_EMOJI.find(([emoji]) => text.startsWith(emoji));
  // The callout draws its own icon for these, so the emoji would be there twice.
  if (match) text = text.slice(match[0].length).replace(/^\ufe0f/, '').trimStart();
  return [`[!${match?.[1] ?? 'note'}]`, ...text.split('\n')].map((l) => (l.trim() ? `> ${l}` : '>')).join('\n');
}
