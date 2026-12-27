/**
 * The note a reviewer reads beside a proposed rewrite: what changed, the code behind each
 * edit, and what nobody could confirm. Review & Activity shows comments as plain text, so
 * there is no Markdown in it.
 */

const LIMIT = 4800; // the server allows 5000 characters

/** "@name" in quoted code would notify that person. A word joiner keeps it readable and inert. */
const quiet = (text) => text.replace(/@(?=[A-Za-z0-9])/g, '@\u2060');

const oneLine = (text, max) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export function reviewerNote({ refLabel, result, modelLabel }) {
  const lines = [];
  if (result.outcome === 'retire') {
    lines.push(`${refLabel} removed the code this page tracks. This adds a notice at the top. If nobody needs the page any more, decline this and delete or archive the page instead.`);
  } else {
    lines.push(result.summary || `Updates this page for ${refLabel}.`);
  }

  const evidence = (item) =>
    `   ${item.file}:${item.line}${item.state === 'removed' ? ' (removed)' : ''}  ${oneLine(item.quote, 140)}`;
  if (result.edits.length > 0) {
    lines.push('', result.edits.length === 1 ? 'The change, and the code behind it:' : `The ${result.edits.length} changes, and the code behind them:`);
    result.edits.forEach((edit, i) => {
      lines.push(`${i + 1}. ${oneLine(edit.why, 220) || 'Updated to match the code.'}`);
      for (const item of edit.evidence.slice(0, 2)) lines.push(evidence(item));
    });
  }
  if (result.evidence?.length > 0) lines.push('', ...result.evidence.slice(0, 5).map(evidence));

  const open = [];
  for (const item of result.open ?? []) {
    open.push(`- ${item.passage ? `"${oneLine(item.passage, 120)}": ` : ''}${oneLine(item.reason, 260)}`);
  }
  if (result.stillNamed?.length > 0) {
    open.push(`- The page still mentions ${result.stillNamed.join(', ')}, which the code no longer has.`);
  }
  if (result.unread?.length > 0) {
    open.push(`- These changes were too long to read: ${oneLine(result.unread.join(', '), 300)}.`);
  }
  if (open.length > 0) lines.push('', 'Please check these yourself. They were left as they are:', ...open);

  lines.push('', `Written by ${modelLabel} from the code change, then checked against the code.`);
  const note = quiet(lines.join('\n'));
  return note.length > LIMIT ? `${note.slice(0, LIMIT)}\n[shortened]` : note;
}
