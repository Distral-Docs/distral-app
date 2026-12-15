import {
  validateHumanLocksPreserved,
  type ConflictHunk,
  type ReconciliationResult,
} from '@distral/shared';

interface MarkdownSection {
  key: string;
  heading: string;
  content: string;
}

function splitMarkdownSections(markdown: string): MarkdownSection[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sections: MarkdownSection[] = [];
  let currentKey = '__preamble__';
  let currentHeading = 'Preamble';
  let buf: string[] = [];
  let inFence = false;

  const flush = () => {
    const content = buf.join('\n').trim();
    if (content || sections.length === 0) {
      sections.push({
        key: currentKey,
        heading: currentHeading,
        content,
      });
    }
    buf = [];
  };

  const seenKeys = new Map<string, number>();

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence) {
      const m = line.match(/^(#{1,6})\s+(.+?)\s*$/);
      if (m) {
        flush();
        const headingText = m[2]!.trim();
        const baseKey = `${m[1]!.length}:${headingText.toLowerCase()}`;
        const count = (seenKeys.get(baseKey) ?? 0) + 1;
        seenKeys.set(baseKey, count);
        currentKey = count === 1 ? baseKey : `${baseKey}#${count}`;
        currentHeading = headingText;
        buf.push(line);
        continue;
      }
    }
    buf.push(line);
  }

  flush();
  return sections;
}

/**
 * Deterministic line-level LCS unified diff generator.
 */
export function computeUnifiedDiff(
  oldText: string,
  newText: string,
  fileLabel = 'page.md',
  contextLines = 3,
): string {
  const a = oldText.replace(/\r\n/g, '\n').split('\n');
  const b = newText.replace(/\r\n/g, '\n').split('\n');

  if (oldText === newText) {
    return '';
  }

  const m = a.length;
  const n = b.length;

  // Guard huge inputs against O(m*n) memory blowup
  if (m * n > 250_000) {
    return [
      `--- a/${fileLabel}`,
      `+++ b/${fileLabel}`,
      `@@ -1,${m} +1,${n} @@`,
      ...a.map((l) => `-${l}`),
      ...b.map((l) => `+${l}`),
    ].join('\n');
  }

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        row[j] = Math.max(nextRow[j]!, row[j + 1]!);
      }
    }
  }

  type EditOp = { type: 'eq' | 'del' | 'add'; oldLine?: number; newLine?: number; text: string };
  const ops: EditOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ type: 'eq', oldLine: i + 1, newLine: j + 1, text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ type: 'del', oldLine: i + 1, text: a[i]! });
      i++;
    } else {
      ops.push({ type: 'add', newLine: j + 1, text: b[j]! });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: 'del', oldLine: i + 1, text: a[i]! });
    i++;
  }
  while (j < n) {
    ops.push({ type: 'add', newLine: j + 1, text: b[j]! });
    j++;
  }

  // Group into hunks with context
  const changeIndices: number[] = [];
  ops.forEach((op, idx) => {
    if (op.type !== 'eq') changeIndices.push(idx);
  });
  if (changeIndices.length === 0) return '';

  const ranges: Array<[number, number]> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const out: string[] = [`--- a/${fileLabel}`, `+++ b/${fileLabel}`];
  for (const [start, end] of ranges) {
    const slice = ops.slice(start, end + 1);
    let oldStart = 1;
    let newStart = 1;
    let oldCount = 0;
    let newCount = 0;

    // Compute starting line numbers before `start`
    let oldPos = 1;
    let newPos = 1;
    for (let k = 0; k < start; k++) {
      const op = ops[k]!;
      if (op.type === 'eq') {
        oldPos++;
        newPos++;
      } else if (op.type === 'del') {
        oldPos++;
      } else {
        newPos++;
      }
    }
    oldStart = oldPos;
    newStart = newPos;

    const lines: string[] = [];
    for (const op of slice) {
      if (op.type === 'eq') {
        oldCount++;
        newCount++;
        lines.push(` ${op.text}`);
      } else if (op.type === 'del') {
        oldCount++;
        lines.push(`-${op.text}`);
      } else {
        newCount++;
        lines.push(`+${op.text}`);
      }
    }

    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    out.push(...lines);
  }

  return out.join('\n');
}

export function reconcileMarkdownThreeWay(params: {
  baseBody: string;
  currentBody: string;
  incomingBody: string;
  filePath: string;
  baseRevision: string;
  currentRevision: string;
  enforceHumanLocks?: boolean;
}): ReconciliationResult {
  const baseSections = splitMarkdownSections(params.baseBody);
  const currentSections = splitMarkdownSections(params.currentBody);
  const incomingSections = splitMarkdownSections(params.incomingBody);

  const baseMap = new Map(baseSections.map((s) => [s.key, s]));
  const currentMap = new Map(currentSections.map((s) => [s.key, s]));
  const incomingMap = new Map(incomingSections.map((s) => [s.key, s]));

  // Preserve order: start with current sections, append any newly introduced incoming sections
  const orderedKeys: string[] = [];
  const seen = new Set<string>();
  for (const s of currentSections) {
    if (!seen.has(s.key)) {
      seen.add(s.key);
      orderedKeys.push(s.key);
    }
  }
  for (const s of incomingSections) {
    if (!seen.has(s.key)) {
      seen.add(s.key);
      orderedKeys.push(s.key);
    }
  }

  const conflicts: ConflictHunk[] = [];
  const mergedParts: string[] = [];

  for (const key of orderedKeys) {
    const base = baseMap.get(key);
    const curr = currentMap.get(key);
    const inc = incomingMap.get(key);

    const baseText = base?.content ?? '';
    const currText = curr?.content ?? '';
    const incText = inc?.content ?? '';

    const currChanged = currText !== baseText;
    const incChanged = incText !== baseText;

    if (!currChanged && !incChanged) {
      if (currText) mergedParts.push(currText);
    } else if (incChanged && !currChanged) {
      if (incText) mergedParts.push(incText);
    } else if (currChanged && !incChanged) {
      if (currText) mergedParts.push(currText);
    } else if (currText === incText) {
      if (currText) mergedParts.push(currText);
    } else {
      const heading = curr?.heading || inc?.heading || base?.heading || 'Section';
      conflicts.push({
        section_heading: heading,
        reason: 'overlapping_section_edit',
        base_content: baseText,
        current_content: currText,
        incoming_content: incText,
      });
      mergedParts.push(
        [
          `<<<<<<< current (${params.currentRevision.slice(0, 7)})`,
          currText,
          '=======',
          incText,
          '>>>>>>> incoming',
        ]
          .filter((l) => l !== undefined)
          .join('\n'),
      );
    }
  }

  const proposedMarkdown = `${mergedParts.filter(Boolean).join('\n\n').trim()}\n`;

  if (params.enforceHumanLocks !== false) {
    const incomingLockCheck = validateHumanLocksPreserved(params.currentBody, params.incomingBody);
    const mergedLockCheck = validateHumanLocksPreserved(params.currentBody, proposedMarkdown);
    if (!incomingLockCheck.valid || !mergedLockCheck.valid) {
      conflicts.push({
        section_heading: 'human:lock',
        reason: 'human_lock_violation',
        base_content: params.baseBody,
        current_content: params.currentBody,
        incoming_content: params.incomingBody,
      });
    }
  }

  const unifiedDiff = computeUnifiedDiff(params.currentBody, proposedMarkdown, params.filePath);

  return {
    status: conflicts.length > 0 ? 'conflicts_detected' : 'clean_merge',
    base_revision: params.baseRevision,
    current_revision: params.currentRevision,
    proposed_markdown: proposedMarkdown,
    unified_diff: unifiedDiff,
    conflicts,
    provider_metadata: {
      mode: 'deterministic',
      provider: 'none',
      data_flow_disclosure: 'local:deterministic_no_llm',
    },
  };
}
