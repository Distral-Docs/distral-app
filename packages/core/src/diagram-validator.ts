/**
 * Deterministic Mermaid and C4 diagram validator plus structured Markdown templates.
 *
 * Uses linear-time line scanning (no backtracking regex) and flags only unambiguous
 * structural defects so valid Mermaid/C4 diagrams never fail with false positives.
 */

export interface DiagramIssue {
  line: number;
  end_line?: number;
  diagram_type?: string;
  code:
    | 'UNCLOSED_FENCE'
    | 'EMPTY_DIAGRAM'
    | 'UNKNOWN_DIAGRAM_TYPE'
    | 'UNBALANCED_SUBGRAPH'
    | 'UNCLOSED_QUOTE'
    | 'UNBALANCED_BRACES';
  message: string;
  allowed?: readonly string[];
}

/** Every diagram type the Mermaid version in the web app draws. Check it when upgrading Mermaid: a missing one can't be saved. */
export const ALLOWED_MERMAID_DIAGRAM_TYPES = [
  'flowchart',
  'graph',
  'sequenceDiagram',
  'classDiagram',
  'stateDiagram',
  'stateDiagram-v2',
  'erDiagram',
  'gantt',
  'pie',
  'journey',
  'gitGraph',
  'mindmap',
  'timeline',
  'quadrantChart',
  'requirementDiagram',
  'sankey-beta',
  'xychart-beta',
  'block-beta',
  'architecture-beta',
  'C4Context',
  'C4Container',
  'C4Component',
  'C4Dynamic',
  'C4Deployment',
  'agentflow',
  'agentflow-beta',
  'block',
  'classDiagram-v2',
  'cynefin-beta',
  'eventmodeling',
  'flowchart-elk',
  'info',
  'ishikawa',
  'ishikawa-beta',
  'kanban',
  'packet',
  'packet-beta',
  'radar-beta',
  'railroad-abnf-beta',
  'railroad-beta',
  'railroad-ebnf-beta',
  'railroad-peg-beta',
  'requirement',
  'sankey',
  'swimlane-beta',
  'treemap',
  'treemap-beta',
  'treeView-beta',
  'usecase-beta',
  'venn-beta',
  'wardley-beta',
  'xychart',
] as const;

const DIAGRAM_TYPE_SET = new Set<string>(ALLOWED_MERMAID_DIAGRAM_TYPES);
const BRACE_CHECKED_TYPES = new Set<string>([
  'classDiagram',
  'classDiagram-v2',
  'erDiagram',
  'stateDiagram',
  'stateDiagram-v2',
  'C4Context',
  'C4Container',
  'C4Component',
  'C4Dynamic',
  'C4Deployment',
]);

const FLOWCHART_TYPES = new Set<string>(['flowchart', 'flowchart-elk', 'graph']);
/** Types where a double quote always starts a string; elsewhere it can be plain text, as in `A->>B: 5" pipe`. */
const QUOTE_CHECKED_TYPES = new Set<string>([
  ...FLOWCHART_TYPES,
  'C4Context',
  'C4Container',
  'C4Component',
  'C4Dynamic',
  'C4Deployment',
]);
const SEQUENCE_BLOCK_OPENERS = new Set<string>([
  'alt',
  'loop',
  'opt',
  'par',
  'par_over',
  'box',
  'rect',
  'critical',
  'break',
]);

function parseFenceOpen(line: string): { marker: '`' | '~'; length: number; info: string } | null {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i += 1;
  const ch = line[i];
  if (ch !== '`' && ch !== '~') return null;
  let end = i;
  while (end < line.length && line[end] === ch) end += 1;
  const length = end - i;
  if (length < 3) return null;
  return { marker: ch, length, info: line.slice(end).trim() };
}

function isFenceClose(line: string, marker: '`' | '~', minLen: number): boolean {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i += 1;
  let end = i;
  while (end < line.length && line[end] === marker) end += 1;
  if (end - i < minLen) return false;
  return line.slice(end).trim() === '';
}

/**
 * Reads one line outside its strings and comments. `inQuote` carries over from the line before,
 * because a label in quotes may span lines.
 */
function scanLine(
  line: string,
  inQuote: boolean,
  quotes: boolean,
): { code: string; inQuote: boolean; braceDelta: number } {
  let code = '';
  let braceDelta = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (!inQuote && ch === '%' && line[i + 1] === '%') break;
    if (ch === '"' && (quotes || inQuote || line.includes('"', i + 1))) {
      inQuote = !inQuote;
      code += ch;
      continue;
    }
    if (inQuote) continue;
    code += ch;
    if (ch === '{') braceDelta += 1;
    else if (ch === '}') braceDelta -= 1;
  }
  return { code, inQuote, braceDelta };
}

/** Braces that are part of an ER relationship ("many" ends, as in `A }|--o{ B`), not of a block. */
function erRelationshipBraces(code: string): number {
  let delta = 0;
  for (let i = 0; i + 1 < code.length; i += 1) {
    if ((code[i] !== '-' || code[i + 1] !== '-') && (code[i] !== '.' || code[i + 1] !== '.')) continue;
    if (code[i + 3] === '{' && (code[i + 2] === 'o' || code[i + 2] === '|')) delta += 1;
    if (code[i - 2] === '}' && (code[i - 1] === 'o' || code[i - 1] === '|')) delta -= 1;
    i += 1;
  }
  return delta;
}

function firstToken(trimmed: string): string {
  let end = 0;
  while (end < trimmed.length) {
    const ch = trimmed[end]!;
    if (ch === ' ' || ch === '\t' || ch === ':' || ch === '(' || ch === '{' || ch === '[' || ch === ';') break;
    end += 1;
  }
  return trimmed.slice(0, end);
}

function validateMermaidBlock(
  lines: string[],
  startLine: number,
  endLine: number,
): DiagramIssue[] {
  const issues: DiagramIssue[] = [];

  // Skip leading blank lines, %% comments, and optional YAML frontmatter (--- ... ---).
  let idx = 0;
  while (idx < lines.length) {
    const trimmed = lines[idx]!.trim();
    if (trimmed.startsWith('%%{')) {
      // A directive such as %%{init: {...}}%% may span lines.
      let closeIdx = idx;
      while (closeIdx < lines.length && !lines[closeIdx]!.includes('}%%')) closeIdx += 1;
      idx = (closeIdx < lines.length ? closeIdx : idx) + 1;
      continue;
    }
    if (!trimmed || trimmed.startsWith('%%')) {
      idx += 1;
      continue;
    }
    if (trimmed === '---') {
      let closeIdx = idx + 1;
      while (closeIdx < lines.length && lines[closeIdx]!.trim() !== '---') {
        closeIdx += 1;
      }
      if (closeIdx < lines.length) {
        idx = closeIdx + 1;
        continue;
      }
    }
    break;
  }

  if (idx >= lines.length) {
    issues.push({
      line: startLine,
      end_line: endLine,
      code: 'EMPTY_DIAGRAM',
      message: `Mermaid block at line ${startLine} is empty. Add a diagram declaration such as "flowchart TD" or "sequenceDiagram".`,
      allowed: ALLOWED_MERMAID_DIAGRAM_TYPES,
    });
    return issues;
  }

  const headerLine = lines[idx]!.trim();
  const diagramType = firstToken(headerLine);
  if (!DIAGRAM_TYPE_SET.has(diagramType)) {
    issues.push({
      line: startLine + idx + 1,
      end_line: endLine,
      diagram_type: diagramType,
      code: 'UNKNOWN_DIAGRAM_TYPE',
      message: `Unknown Mermaid diagram type "${diagramType}" at line ${startLine + idx + 1}.`,
      allowed: ALLOWED_MERMAID_DIAGRAM_TYPES,
    });
    return issues;
  }

  let subgraphDepth = 0;
  let seqBlockDepth = 0;
  let braceDepth = 0;
  let badBrace = false;
  let inQuote = false;
  let quoteLine = 0;
  const quotes = QUOTE_CHECKED_TYPES.has(diagramType);

  for (let i = idx; i < lines.length; i += 1) {
    const raw = lines[i]!;
    const absLine = startLine + i + 1;
    if (!inQuote && (!raw.trim() || raw.trim().startsWith('%%'))) continue;

    const wasInQuote = inQuote;
    const scanned = scanLine(raw, inQuote, quotes);
    inQuote = scanned.inQuote;
    if (inQuote && !wasInQuote) quoteLine = absLine;

    for (const [part, statement] of scanned.code.split(';').entries()) {
      // The rest of a label that began on an earlier line is text.
      if (part === 0 && wasInQuote) continue;
      const trimmed = statement.trim();
      const tok = firstToken(trimmed);
      if (FLOWCHART_TYPES.has(diagramType)) {
        if (tok === 'subgraph') subgraphDepth += 1;
        else if (trimmed === 'end') {
          subgraphDepth -= 1;
          if (subgraphDepth < 0) {
            issues.push({
              line: absLine,
              end_line: endLine,
              diagram_type: diagramType,
              code: 'UNBALANCED_SUBGRAPH',
              message: `Unexpected "end" without matching "subgraph" at line ${absLine}.`,
            });
            subgraphDepth = 0;
          }
        }
      } else if (diagramType === 'sequenceDiagram') {
        if (SEQUENCE_BLOCK_OPENERS.has(tok.toLowerCase())) seqBlockDepth += 1;
        else if (trimmed.toLowerCase() === 'end') {
          seqBlockDepth -= 1;
          if (seqBlockDepth < 0) {
            issues.push({
              line: absLine,
              end_line: endLine,
              diagram_type: diagramType,
              code: 'UNBALANCED_SUBGRAPH',
              message: `Unexpected "end" without matching sequence block opener at line ${absLine}.`,
            });
            seqBlockDepth = 0;
          }
        }
      }
    }

    if (BRACE_CHECKED_TYPES.has(diagramType)) {
      braceDepth += scanned.braceDelta;
      if (diagramType === 'erDiagram') braceDepth -= erRelationshipBraces(scanned.code);
      if (braceDepth < 0) {
        badBrace = true;
        braceDepth = 0;
      }
    }
  }

  if (inQuote) {
    issues.push({
      line: quoteLine,
      end_line: endLine,
      diagram_type: diagramType,
      code: 'UNCLOSED_QUOTE',
      message: `Unclosed double quote in Mermaid ${diagramType} block at line ${quoteLine}.`,
    });
    // Everything after the quote was read as text, so what it seems to leave open says nothing.
    return issues;
  }
  if (FLOWCHART_TYPES.has(diagramType) && subgraphDepth > 0) {
    issues.push({
      line: startLine,
      end_line: endLine,
      diagram_type: diagramType,
      code: 'UNBALANCED_SUBGRAPH',
      message: `Mermaid ${diagramType} block starting at line ${startLine} has ${subgraphDepth} unclosed "subgraph" block(s).`,
    });
  }
  if (diagramType === 'sequenceDiagram' && seqBlockDepth > 0) {
    issues.push({
      line: startLine,
      end_line: endLine,
      diagram_type: diagramType,
      code: 'UNBALANCED_SUBGRAPH',
      message: `Mermaid sequenceDiagram block starting at line ${startLine} has ${seqBlockDepth} unclosed control block(s).`,
    });
  }
  if (BRACE_CHECKED_TYPES.has(diagramType) && (badBrace || braceDepth !== 0)) {
    issues.push({
      line: startLine,
      end_line: endLine,
      diagram_type: diagramType,
      code: 'UNBALANCED_BRACES',
      message: `Mermaid ${diagramType} block starting at line ${startLine} has unbalanced "{" / "}" braces.`,
    });
  }

  return issues;
}

/**
 * Validates all fenced `mermaid` blocks in a Markdown document.
 * Non-mermaid fences are skipped so nested documentation examples never trigger errors.
 */
export function validateMermaidDiagrams(markdown: string): DiagramIssue[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const issues: DiagramIssue[] = [];

  let activeFence: {
    marker: '`' | '~';
    length: number;
    isMermaid: boolean;
    startLine: number;
    body: string[];
  } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!activeFence) {
      const open = parseFenceOpen(line);
      if (!open) continue;
      const lang = firstToken(open.info).toLowerCase();
      activeFence = {
        marker: open.marker,
        length: open.length,
        isMermaid: lang === 'mermaid',
        startLine: i + 1,
        body: [],
      };
      continue;
    }

    if (isFenceClose(line, activeFence.marker, activeFence.length)) {
      if (activeFence.isMermaid) {
        issues.push(...validateMermaidBlock(activeFence.body, activeFence.startLine, i + 1));
      }
      activeFence = null;
      continue;
    }

    if (activeFence.isMermaid) {
      activeFence.body.push(line);
    }
  }

  if (activeFence?.isMermaid) {
    issues.push({
      line: activeFence.startLine,
      code: 'UNCLOSED_FENCE',
      message: `Unclosed Mermaid code fence opened at line ${activeFence.startLine}. Add a closing fence ("\`\`\`" or "~~~").`,
    });
  }

  return issues;
}

export interface StructuredPageTemplate {
  id: 'decision' | 'architecture' | 'runbook' | 'spec';
  page_type: 'decision' | 'architecture' | 'runbook' | 'spec';
  title: string;
  description: string;
  required_sections: string[];
  content_markdown: string;
}

export const STRUCTURED_PAGE_TEMPLATES: readonly StructuredPageTemplate[] = [
  {
    id: 'decision',
    page_type: 'decision',
    title: 'Architecture Decision Record',
    description: 'Capture context, options considered, final decision, and consequences with a decision flow diagram.',
    required_sections: ['Context', 'Decision', 'Consequences'],
    content_markdown: [
      '## Context',
      '',
      'Describe the problem, constraints, and forces driving this decision.',
      '',
      '## Decision',
      '',
      'State the chosen approach clearly and note what it supersedes.',
      '',
      '```mermaid',
      'flowchart LR',
      '  Problem["Problem Statement"] --> OptionA["Chosen Option"]',
      '  Problem --> OptionB["Rejected Option"]',
      '```',
      '',
      '## Consequences',
      '',
      '- **Positive:** ...',
      '- **Trade-offs:** ...',
      '',
    ].join('\n'),
  },
  {
    id: 'architecture',
    page_type: 'architecture',
    title: 'System Architecture Overview',
    description: 'Document system components, boundaries, and runtime dependencies using a C4 Container diagram.',
    required_sections: ['Overview', 'Components', 'Data Flow'],
    content_markdown: [
      '## Overview',
      '',
      'Summarize what this system does, who owns it, and its key SLOs.',
      '',
      '## Components',
      '',
      '```mermaid',
      'C4Container',
      '  title System Container Diagram',
      '  Person(user, "User", "Interacts with the system")',
      '  Container(api, "API Server", "TypeScript", "Handles HTTP and MCP requests")',
      '  ContainerDb(db, "Database", "SQLite", "Stores canonical state")',
      '  Rel(user, api, "Uses", "HTTPS")',
      '  Rel(api, db, "Reads/Writes")',
      '```',
      '',
      '## Data Flow',
      '',
      'Describe write paths, consistency guarantees, and failure recovery.',
      '',
    ].join('\n'),
  },
  {
    id: 'runbook',
    page_type: 'runbook',
    title: 'Operational Runbook',
    description: 'Step-by-step triage, mitigation, and recovery guide with an escalation sequence diagram.',
    required_sections: ['Symptoms', 'Diagnosis', 'Mitigation', 'Verification'],
    content_markdown: [
      '## Symptoms',
      '',
      'List alert names, user-facing impact, and dashboards to check first.',
      '',
      '## Diagnosis',
      '',
      '```mermaid',
      'sequenceDiagram',
      '  participant OnCall as On-Call Engineer',
      '  participant Monitor as Monitoring',
      '  participant Service as Target Service',
      '  OnCall->>Monitor: Check error rate and latency',
      '  OnCall->>Service: Inspect health and recent deploys',
      '```',
      '',
      '## Mitigation',
      '',
      '1. Confirm recent changes or rollbacks.',
      '2. Apply safe mitigation steps.',
      '',
      '## Verification',
      '',
      'Define objective health checks confirming recovery.',
      '',
    ].join('\n'),
  },
  {
    id: 'spec',
    page_type: 'spec',
    title: 'Technical Specification',
    description: 'Design spec for a new feature covering goals, interfaces, security, and rollout plan.',
    required_sections: ['Goals', 'Design', 'Security & Risks', 'Rollout'],
    content_markdown: [
      '## Goals',
      '',
      '- Primary goals and explicit non-goals.',
      '',
      '## Design',
      '',
      '```mermaid',
      'flowchart TD',
      '  Client["Client"] --> Endpoint["API / MCP Endpoint"]',
      '  Endpoint --> Core["Core Service"]',
      '  Core --> Store["Persistence Layer"]',
      '```',
      '',
      '## Security & Risks',
      '',
      '- Auth boundaries, validation, and failure modes.',
      '',
      '## Rollout',
      '',
      '- Testing strategy, migration steps, and rollback criteria.',
      '',
    ].join('\n'),
  },
];
