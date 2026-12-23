export type DiffRow =
  | { kind: 'file'; text: string }
  | { kind: 'hunk'; text: string }
  | { kind: 'context' | 'added' | 'removed'; text: string; oldLine: number | null; newLine: number | null };

/**
 * Turns a unified diff into rows with the line numbers of the page itself.
 * Git's own header lines become one row per file.
 */
export function parseUnifiedDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  // Lines still owed to the current hunk. A removed line whose text starts with "--" looks like a
  // file header, so headers are only recognised between hunks.
  let oldLeft = 0;
  let newLeft = 0;
  let oldPath = '';

  for (const line of diff.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newLeft = Number(hunk[4] ?? 1);
      rows.push({ kind: 'hunk', text: hunk[5] ?? '' });
      continue;
    }
    if (oldLeft <= 0 && newLeft <= 0) {
      if (line.startsWith('--- ')) oldPath = line.slice(4);
      if (line.startsWith('+++ ')) {
        const path = line.slice(4) === '/dev/null' ? oldPath : line.slice(4);
        rows.push({ kind: 'file', text: path.replace(/^[ab]\//, '') });
      }
      continue;
    }
    if (line.startsWith('+')) {
      rows.push({ kind: 'added', text: line.slice(1), oldLine: null, newLine: newLine++ });
      newLeft--;
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'removed', text: line.slice(1), oldLine: oldLine++, newLine: null });
      oldLeft--;
    } else if (!line.startsWith('\\')) {
      rows.push({ kind: 'context', text: line.slice(1), oldLine: oldLine++, newLine: newLine++ });
      oldLeft--;
      newLeft--;
    }
  }
  return rows;
}

export function countChanges(rows: DiffRow[]): { added: number; removed: number } {
  return {
    added: rows.filter((r) => r.kind === 'added').length,
    removed: rows.filter((r) => r.kind === 'removed').length,
  };
}
