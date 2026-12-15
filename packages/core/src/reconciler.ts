import {
  validateHumanLocksPreserved,
  type ConflictHunk,
  type MergeNote,
  type ReconciliationResult,
} from '@distral/shared';
import { merge3Lines, sameIgnoringWhitespace } from './diff3.js';

interface MarkdownSection {
  /** Stable identity: heading level + text, qualified by its parent only when the name repeats. */
  key: string;
  level: number;
  heading: string;
  /** Section lines including its heading line (none for the preamble). */
  lines: string[];
}

const LOCK_BLOCK_RE = /<!--\s*human:lock\s*-->[\s\S]*?<!--\s*\/human:lock\s*-->/g;

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function splitMarkdownSections(markdown: string): MarkdownSection[] {
  const lines = normalizeNewlines(markdown).split('\n');
  type Raw = { level: number; heading: string; parent: string; lines: string[] };
  const raws: Raw[] = [{ level: 0, heading: 'Preamble', parent: '', lines: [] }];
  const stack: Array<{ level: number; name: string }> = [];
  let inFence = false;
  let fenceMarker = '';

  for (const line of lines) {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1]!.charAt(0);
      } else if (fence[1]!.charAt(0) === fenceMarker) {
        inFence = false;
      }
    }
    const m = !inFence && !fence ? line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/) : null;
    if (m) {
      const level = m[1]!.length;
      const heading = m[2]!.trim();
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop();
      const parent = stack.map((s) => s.name).join('/');
      const name = `${level}:${heading.toLowerCase()}`;
      stack.push({ level, name });
      raws.push({ level, heading, parent, lines: [line] });
    } else {
      raws[raws.length - 1]!.lines.push(line);
    }
  }

  // Qualify repeated heading names with their parent path, then number exact repeats.
  const nameCounts = new Map<string, number>();
  for (const r of raws) {
    const name = r.level === 0 ? '__preamble__' : `${r.level}:${r.heading.toLowerCase()}`;
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const sections: MarkdownSection[] = [];
  for (const r of raws) {
    const name = r.level === 0 ? '__preamble__' : `${r.level}:${r.heading.toLowerCase()}`;
    let key = name;
    if ((nameCounts.get(name) ?? 0) > 1) key = `${r.parent}/${name}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n > 1) key = `${key}#${n}`;
    sections.push({ key, level: r.level, heading: r.heading, lines: trimBlankEdges(r.lines) });
  }
  return sections.filter((s) => s.level > 0 || s.lines.length > 0);
}

function trimBlankEdges(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start++;
  while (end > start && lines[end - 1]!.trim() === '') end--;
  return lines.slice(start, end);
}

function bodyKeys(section: MarkdownSection): string[] {
  const body = section.level > 0 ? section.lines.slice(1) : section.lines;
  return body.map((l) => l.trimEnd()).filter((l) => l.length > 0);
}

function words(lines: string[]): Set<string> {
  return new Set(
    lines
      .join(' ')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1),
  );
}

/** Word overlap between two section bodies, so a rename plus light edits still matches. */
function similarity(a: string[], b: string[]): number {
  const sa = words(a);
  const sb = words(b);
  if (sa.size === 0 && sb.size === 0) return 1;
  let shared = 0;
  for (const w of sa) if (sb.has(w)) shared++;
  return shared / Math.max(sa.size, sb.size);
}

/**
 * Maps sections that were renamed in `side` back to their base identity, so a
 * heading rename on one side and a body edit on the other merge cleanly.
 */
function alignRenames(base: MarkdownSection[], side: MarkdownSection[]): Map<string, string> {
  const baseKeys = new Set(base.map((s) => s.key));
  const sideKeys = new Set(side.map((s) => s.key));
  const missing = base.filter((s) => !sideKeys.has(s.key) && s.level > 0);
  const added = side.filter((s) => !baseKeys.has(s.key) && s.level > 0);
  const renames = new Map<string, string>();
  const used = new Set<string>();
  for (const a of added) {
    let best: MarkdownSection | undefined;
    let bestScore = 0;
    for (const m of missing) {
      if (used.has(m.key) || m.level !== a.level) continue;
      // A close heading lets a lightly edited body still count as the same section.
      const headingScore = similarity([m.heading], [a.heading]);
      const bodyScore = similarity(bodyKeys(m), bodyKeys(a));
      const score = headingScore >= 0.5 ? Math.max(bodyScore, Math.min(1, bodyScore + 0.3)) : bodyScore;
      if (score > bestScore) {
        best = m;
        bestScore = score;
      }
    }
    if (best && bestScore >= 0.6 && bodyKeys(best).length > 0) {
      renames.set(a.key, best.key);
      used.add(best.key);
    }
  }
  return renames;
}

function lockBlocks(text: string): string[] {
  return text.match(LOCK_BLOCK_RE) ?? [];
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
  const enforceLocks = params.enforceHumanLocks !== false;
  const baseSections = splitMarkdownSections(params.baseBody);
  const currentSections = splitMarkdownSections(params.currentBody);
  const incomingSections = splitMarkdownSections(params.incomingBody);

  // Give renamed sections their base identity on each side.
  const currentRenames = alignRenames(baseSections, currentSections);
  const incomingRenames = alignRenames(baseSections, incomingSections);
  const idOf = (renames: Map<string, string>, s: MarkdownSection) => renames.get(s.key) ?? s.key;

  const baseMap = new Map(baseSections.map((s) => [s.key, s]));
  const currentMap = new Map(currentSections.map((s) => [idOf(currentRenames, s), s]));
  const incomingMap = new Map(incomingSections.map((s) => [idOf(incomingRenames, s), s]));

  // Order: current's order; sections only incoming has go right after their
  // predecessor in incoming's order (or at the top if they lead the page).
  const order: string[] = currentSections.map((s) => idOf(currentRenames, s));
  const placed = new Set(order);
  let anchor: string | null = null;
  for (const s of incomingSections) {
    const id = idOf(incomingRenames, s);
    if (!placed.has(id)) {
      const insertAt = anchor === null ? (order[0] === '__preamble__' ? 1 : 0) : order.indexOf(anchor) + 1;
      order.splice(insertAt, 0, id);
      placed.add(id);
    }
    anchor = id;
  }

  const conflicts: ConflictHunk[] = [];
  const notes: MergeNote[] = [];
  const mergedParts: string[] = [];
  const labels = {
    current: `current (${params.currentRevision.slice(0, 7)})`,
    incoming: 'incoming',
  };

  for (const id of order) {
    const base = baseMap.get(id);
    const curr = currentMap.get(id);
    const inc = incomingMap.get(id);
    const baseLines = base?.lines ?? [];
    const currLines = curr?.lines ?? [];
    const incLines = inc?.lines ?? [];
    const heading = curr?.heading ?? inc?.heading ?? base?.heading ?? 'Section';

    const currChanged = !sameIgnoringWhitespace(currLines, baseLines) || (!!base && !curr);
    const incChanged = !sameIgnoringWhitespace(incLines, baseLines) || (!!base && !inc);

    let sectionLines: string[];
    if (!currChanged && !incChanged) {
      sectionLines = currLines;
    } else if (!currChanged) {
      sectionLines = incLines; // includes a deletion by incoming
    } else if (!incChanged) {
      sectionLines = currLines; // includes a deletion by current
    } else if (sameIgnoringWhitespace(currLines, incLines) && !!curr === !!inc) {
      sectionLines = currLines;
    } else if (!curr || !inc) {
      // One side deleted the section, the other edited it.
      conflicts.push({
        section_heading: heading,
        reason: 'overlapping_section_edit',
        base_content: baseLines.join('\n'),
        current_content: currLines.join('\n'),
        incoming_content: incLines.join('\n'),
      });
      sectionLines = [`<<<<<<< ${labels.current}`, ...currLines, '=======', ...incLines, `>>>>>>> ${labels.incoming}`];
    } else if (!base) {
      // Both sides added a section with the same heading and different content.
      conflicts.push({
        section_heading: heading,
        reason: 'overlapping_section_edit',
        base_content: '',
        current_content: currLines.join('\n'),
        incoming_content: incLines.join('\n'),
      });
      sectionLines = [`<<<<<<< ${labels.current}`, ...currLines, '=======', ...incLines, `>>>>>>> ${labels.incoming}`];
    } else {
      const merged = merge3Lines(baseLines, currLines, incLines, labels);
      sectionLines = merged.lines;
      if (merged.conflicts.length > 0) {
        conflicts.push({
          section_heading: heading,
          reason: 'overlapping_section_edit',
          base_content: baseLines.join('\n'),
          current_content: currLines.join('\n'),
          incoming_content: incLines.join('\n'),
        });
      }
      if (merged.unions > 0) {
        notes.push({
          section_heading: heading,
          kind: 'kept_both_insertions',
          detail: `Both sides inserted lines at the same place ${merged.unions === 1 ? 'once' : `${merged.unions} times`}; kept both, current first.`,
        });
      }
    }

    // A human:lock block committed in this section must survive verbatim.
    if (enforceLocks && curr) {
      const joined = sectionLines.join('\n');
      const committed = lockBlocks(currLines.join('\n'));
      const broken = committed.filter((block) => !joined.includes(block));
      // Incoming dropping or rewriting a lock that was already in base is flagged
      // even when the merge kept it (for example inside a conflict hunk), because
      // resolving that hunk toward incoming would lose the human's text.
      const baseText = baseLines.join('\n');
      const incText = incLines.join('\n');
      const attacked = committed.filter((block) => baseText.includes(block) && !incText.includes(block));
      if (broken.length > 0 || attacked.length > 0) {
        conflicts.push({
          section_heading: heading,
          reason: 'human_lock_violation',
          base_content: baseLines.join('\n'),
          current_content: currLines.join('\n'),
          incoming_content: incLines.join('\n'),
        });
        if (broken.length > 0) sectionLines = currLines; // keep the human version in the proposal
      }
    }

    if (curr && inc && base && curr.heading !== base.heading && inc.heading === base.heading) {
      notes.push({ section_heading: curr.heading, kind: 'heading_renamed', detail: `Current renamed "${base.heading}".` });
    } else if (curr && inc && base && inc.heading !== base.heading && curr.heading === base.heading) {
      notes.push({ section_heading: inc.heading, kind: 'heading_renamed', detail: `Incoming renamed "${base.heading}".` });
    }

    const text = sectionLines.join('\n').trim();
    if (text) mergedParts.push(text);
  }

  const proposedMarkdown = `${mergedParts.join('\n\n').trim()}\n`;

  // Final guard: every lock in the committed page is still present, in order.
  if (enforceLocks) {
    const finalCheck = validateHumanLocksPreserved(normalizeNewlines(params.currentBody), proposedMarkdown);
    if (!finalCheck.valid && !conflicts.some((c) => c.reason === 'human_lock_violation')) {
      conflicts.push({
        section_heading: 'human:lock',
        reason: 'human_lock_violation',
        base_content: params.baseBody,
        current_content: params.currentBody,
        incoming_content: params.incomingBody,
      });
    }
  }

  const unifiedDiff = computeUnifiedDiff(normalizeNewlines(params.currentBody), proposedMarkdown, params.filePath);

  return {
    status: conflicts.length > 0 ? 'conflicts_detected' : 'clean_merge',
    base_revision: params.baseRevision,
    current_revision: params.currentRevision,
    proposed_markdown: proposedMarkdown,
    unified_diff: unifiedDiff,
    conflicts,
    ...(notes.length > 0 ? { merge_notes: notes } : {}),
    provider_metadata: {
      mode: 'deterministic',
      provider: 'none',
      data_flow_disclosure: 'local:deterministic_no_llm',
    },
  };
}
