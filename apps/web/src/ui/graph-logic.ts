/**
 * Knowledge graph model: filtering, neighbourhoods, a small force layout and
 * the colours per page type. Pure functions so the view stays thin and tested.
 */
import type { GraphEdge, GraphEdgeKind, GraphNode, GraphResponse } from '../api';

/** Mid-tone colours that read on both the light and the dark theme. */
export const TYPE_COLORS: Record<string, string> = {
  decision: '#E5484D',
  spec: '#3E63DD',
  architecture: '#8E4EC6',
  guide: '#12A594',
  runbook: '#F76B15',
  note: '#868E96',
  reference: '#46A758',
  index: '#B7950B',
};
const FALLBACK_COLORS = ['#D6409F', '#0090FF', '#AB4ABA', '#30A46C'];

export function typeColor(type: string): string {
  if (TYPE_COLORS[type]) return TYPE_COLORS[type]!;
  let h = 0;
  for (const ch of type) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FALLBACK_COLORS[h % FALLBACK_COLORS.length]!;
}

/** A filter key per edge: the relation name for typed relations, else the kind. */
export function edgeKey(edge: Pick<GraphEdge, 'kind' | 'rel'>): string {
  return edge.kind === 'relation' ? `rel:${edge.rel ?? ''}` : edge.kind;
}

export function edgeKeyLabel(key: string): string {
  if (key.startsWith('rel:')) return key.slice(4).replace(/_/g, ' ');
  if (key === 'wikilink') return 'links in text';
  if (key === 'related') return 'related';
  if (key === 'supersedes') return 'supersedes';
  return key;
}

/** One colour per relation, spaced so neighbours in the legend are easy to tell apart on both themes. */
export const RELATION_COLORS = ['#7C5CFC', '#D9730D', '#0B8F86', '#D6409F', '#2F7FE0', '#4E9A2E', '#C2410C', '#8F7A1B'];
const RELATION_DASHES = [undefined, '7 3', '2 3'];

export interface EdgeStyle {
  stroke: string;
  dash?: string;
  width: number;
}

/**
 * How each kind of link is drawn. Relations take colours in name order, then the
 * same colours dashed, so no two relations in a wiki look the same.
 */
export function edgeStyles(keys: string[]): Map<string, EdgeStyle> {
  const styles = new Map<string, EdgeStyle>([
    ['wikilink', { stroke: 'var(--ink-faint)', width: 1 }],
    ['related', { stroke: 'var(--ink-muted)', width: 1.1, dash: '2 3' }],
    ['supersedes', { stroke: 'var(--status-amber)', width: 1.4, dash: '6 3' }],
  ]);
  const relations = [...new Set(keys.filter((k) => k.startsWith('rel:')))].sort();
  relations.forEach((key, i) => {
    const dash = RELATION_DASHES[Math.floor(i / RELATION_COLORS.length) % RELATION_DASHES.length];
    styles.set(key, { stroke: RELATION_COLORS[i % RELATION_COLORS.length]!, width: 1.6, ...(dash ? { dash } : {}) });
  });
  return styles;
}

export interface LabelRequest {
  id: string;
  text: string;
  /** Centre of the page's dot on screen, and its radius there. */
  x: number;
  y: number;
  r: number;
  fontSize: number;
  /** Higher goes first. */
  priority: number;
  /** Shown even when it has to cover something. */
  always?: boolean;
}

export interface PlacedLabel {
  id: string;
  text: string;
  /** Middle of the text on screen. */
  x: number;
  y: number;
  fontSize: number;
}

/** Roughly how wide a line of text is: wide scripts take a full em, Latin a little over half. */
export function textWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) em += (ch.codePointAt(0) ?? 0) >= 0x1100 ? 1 : /[A-Z]/.test(ch) ? 0.66 : 0.53;
  return em * fontSize;
}

/** Shortens a page title for the canvas without splitting an emoji or accent. */
export function shortTitle(title: string, max = 32): string {
  const chars = [...title];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : title;
}

/**
 * Picks which names to show so that none covers another: the most important
 * first, each tried below its dot, then above, right and left. A name with no
 * free place waits until there is room, for example after zooming in.
 */
export function placeLabels(requests: LabelRequest[], width: number, height: number): PlacedLabel[] {
  type Box = { x1: number; y1: number; x2: number; y2: number };
  const boxes: Box[] = [];
  const placed: PlacedLabel[] = [];
  const hits = (b: Box, others: Box[]) => others.some((o) => b.x1 < o.x2 && b.x2 > o.x1 && b.y1 < o.y2 && b.y2 > o.y1);
  const dots = requests.map((q) => ({ id: q.id, x1: q.x - q.r, y1: q.y - q.r, x2: q.x + q.r, y2: q.y + q.r }));
  const order = [...requests].sort(
    (a, b) => Number(b.always ?? false) - Number(a.always ?? false) || b.priority - a.priority || (a.id < b.id ? -1 : 1),
  );
  for (const q of order) {
    if (q.x < 0 || q.y < 0 || q.x > width || q.y > height) continue;
    const w = textWidth(q.text, q.fontSize);
    const h = q.fontSize * 1.25;
    const spots = [
      { x: q.x, y: q.y + q.r + 3 + h / 2 },
      { x: q.x, y: q.y - q.r - 3 - h / 2 },
      { x: q.x + q.r + 5 + w / 2, y: q.y },
      { x: q.x - q.r - 5 - w / 2, y: q.y },
    ];
    const boxAt = (s: { x: number; y: number }): Box => ({ x1: s.x - w / 2 - 2, y1: s.y - h / 2, x2: s.x + w / 2 + 2, y2: s.y + h / 2 });
    const inView = (b: Box) => b.x1 >= 0 && b.x2 <= width && b.y1 >= 0 && b.y2 <= height;
    const others = dots.filter((d) => d.id !== q.id);
    let spot = spots.find((s) => inView(boxAt(s)) && !hits(boxAt(s), boxes) && !hits(boxAt(s), others));
    if (!spot && q.always) spot = spots.find((s) => inView(boxAt(s)) && !hits(boxAt(s), boxes)) ?? spots[0];
    if (!spot) continue;
    boxes.push(boxAt(spot));
    placed.push({ id: q.id, text: q.text, x: spot.x, y: spot.y, fontSize: q.fontSize });
  }
  return placed;
}

export interface GraphFilters {
  /** Page types to hide. */
  hiddenTypes: Set<string>;
  /** Edge keys (see edgeKey) to hide. */
  hiddenEdges: Set<string>;
  workspace: string | null;
  hideOrphans: boolean;
  /** Show only pages within `depth` links of `path`. */
  focus: { path: string; depth: number } | null;
}

export const NO_FILTERS: GraphFilters = {
  hiddenTypes: new Set(),
  hiddenEdges: new Set(),
  workspace: null,
  hideOrphans: false,
  focus: null,
};

export interface GraphModel {
  nodes: GraphNode[];
  edges: GraphEdge[];
  degree: Map<string, number>;
}

/** Pages within `depth` hops of `start`, following links both ways. */
export function neighborhood(edges: GraphEdge[], start: string, depth: number): Set<string> {
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, new Set());
    adj.get(a)!.add(b);
  };
  for (const e of edges) {
    link(e.source, e.target);
    link(e.target, e.source);
  }
  const seen = new Set([start]);
  let frontier = [start];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const n of frontier) {
      for (const m of adj.get(n) ?? []) {
        if (!seen.has(m)) {
          seen.add(m);
          next.push(m);
        }
      }
    }
    frontier = next;
  }
  return seen;
}

/** Applies the filters, in the order a person expects: types, links, workspace, focus, orphans. */
export function buildGraphModel(data: GraphResponse, filters: GraphFilters): GraphModel {
  let nodes = data.nodes.filter(
    (n) => !filters.hiddenTypes.has(n.page_type) && (!filters.workspace || n.workspace === filters.workspace),
  );
  let keep = new Set(nodes.map((n) => n.path));
  let edges = data.edges.filter(
    (e) => !filters.hiddenEdges.has(edgeKey(e)) && keep.has(e.source) && keep.has(e.target),
  );
  if (filters.focus && keep.has(filters.focus.path)) {
    const near = neighborhood(edges, filters.focus.path, filters.focus.depth);
    nodes = nodes.filter((n) => near.has(n.path));
    keep = near;
    edges = edges.filter((e) => near.has(e.source) && near.has(e.target));
  }
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }
  if (filters.hideOrphans) {
    nodes = nodes.filter((n) => (degree.get(n.path) ?? 0) > 0 || n.path === filters.focus?.path);
  }
  return { nodes, edges, degree };
}

/** Counts per page type and per edge key, for the filter chips. */
export function graphFacets(data: GraphResponse): {
  types: Array<{ type: string; count: number }>;
  edgeKeys: Array<{ key: string; count: number }>;
  workspaces: string[];
} {
  const types = new Map<string, number>();
  for (const n of data.nodes) types.set(n.page_type, (types.get(n.page_type) ?? 0) + 1);
  const keys = new Map<string, number>();
  for (const e of data.edges) keys.set(edgeKey(e), (keys.get(edgeKey(e)) ?? 0) + 1);
  const order = (k: string) => (k.startsWith('rel:') ? 0 : k === 'wikilink' ? 1 : 2);
  return {
    types: [...types].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    edgeKeys: [...keys]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => order(a.key) - order(b.key) || a.key.localeCompare(b.key)),
    workspaces: [...new Set(data.nodes.map((n) => n.workspace))].sort(),
  };
}

/** Outgoing and incoming links of one page, for the details panel. */
export function linksOf(
  edges: GraphEdge[],
  path: string,
): { outgoing: GraphEdge[]; incoming: GraphEdge[] } {
  return {
    outgoing: edges.filter((e) => e.source === path),
    incoming: edges.filter((e) => e.target === path),
  };
}

/** Node radius grows gently with the number of links. */
export function nodeRadius(degree: number): number {
  return 5 + Math.min(11, Math.sqrt(degree) * 2.6);
}

/** The same radius in graph units, but never so small on screen that a zoomed-out page is a speck. */
export function drawnRadius(degree: number, zoom: number): number {
  return (nodeRadius(degree) * Math.max(zoom, 0.6)) / zoom;
}

export interface Point {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Pinned by dragging: the layout leaves it where it was dropped. */
  fixed?: boolean;
}

/** Small seeded random, so the same wiki lays out the same way each visit. */
function seeded(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * A force layout: links pull, pages push apart, a weak pull to the centre
 * keeps separate clusters on screen. `step` advances one tick and returns
 * the remaining energy; callers stop when it is small.
 */
export class ForceLayout {
  readonly points = new Map<string, Point>();
  private links: Array<[string, string]> = [];
  alpha = 1;

  constructor(nodes: Array<Pick<GraphNode, 'path'>>, edges: Array<Pick<GraphEdge, 'source' | 'target'>>, previous?: Map<string, Point>) {
    this.setGraph(nodes, edges, previous);
  }

  setGraph(
    nodes: Array<Pick<GraphNode, 'path'>>,
    edges: Array<Pick<GraphEdge, 'source' | 'target'>>,
    previous?: Map<string, Point>,
  ): void {
    const old = previous ?? new Map(this.points);
    this.points.clear();
    nodes.forEach((n, i) => {
      const prior = old.get(n.path);
      if (prior) {
        this.points.set(n.path, { ...prior, vx: 0, vy: 0 });
        return;
      }
      const rand = seeded(hashString(n.path));
      // Start on a sunflower spiral so the first frames already look spread out.
      const angle = i * 2.399963 + rand() * 0.3;
      const radius = 18 * Math.sqrt(i + 0.5) * (1 + rand() * 0.1);
      this.points.set(n.path, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, vx: 0, vy: 0 });
    });
    const seen = new Set<string>();
    this.links = [];
    for (const e of edges) {
      if (!this.points.has(e.source) || !this.points.has(e.target) || e.source === e.target) continue;
      const key = e.source < e.target ? `${e.source}\u0000${e.target}` : `${e.target}\u0000${e.source}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.links.push([e.source, e.target]);
    }
    this.alpha = 1;
  }

  step(): number {
    const pts = [...this.points.values()];
    const n = pts.length;
    if (n === 0) return 0;
    const alpha = this.alpha;
    const repulsion = 900;
    // Pages push each other apart (all pairs; fine for a few hundred pages).
    for (let i = 0; i < n; i++) {
      const a = pts[i]!;
      for (let j = i + 1; j < n; j++) {
        const b = pts[j]!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) {
          dx = (i - j) * 0.1;
          dy = 0.1;
          d2 = dx * dx + dy * dy;
        }
        if (d2 > 250000) continue; // far apart: negligible
        const f = (repulsion * alpha) / d2;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    }
    // Links pull towards a rest length.
    const rest = 70;
    for (const [s, t] of this.links) {
      const a = this.points.get(s)!;
      const b = this.points.get(t)!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const f = ((d - rest) / d) * 0.06 * alpha;
      a.vx += dx * f;
      a.vy += dy * f;
      b.vx -= dx * f;
      b.vy -= dy * f;
    }
    let energy = 0;
    for (const p of pts) {
      p.vx -= p.x * 0.012 * alpha;
      p.vy -= p.y * 0.012 * alpha;
      if (p.fixed) {
        p.vx = 0;
        p.vy = 0;
        continue;
      }
      p.vx *= 0.6;
      p.vy *= 0.6;
      const speed = Math.hypot(p.vx, p.vy);
      if (speed > 40) {
        p.vx = (p.vx / speed) * 40;
        p.vy = (p.vy / speed) * 40;
      }
      p.x += p.vx;
      p.y += p.vy;
      energy += p.vx * p.vx + p.vy * p.vy;
    }
    this.alpha = Math.max(0, alpha * 0.985 - 0.001);
    return energy / n;
  }

  /** Runs until settled or out of steps; used for tests and big graphs. */
  settle(maxSteps = 400): number {
    let steps = 0;
    while (steps < maxSteps && this.alpha > 0.02) {
      this.step();
      steps++;
    }
    return steps;
  }

  bounds(): { minX: number; minY: number; maxX: number; maxY: number } {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of this.points.values()) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    if (!Number.isFinite(minX)) return { minX: -100, minY: -100, maxX: 100, maxY: 100 };
    return { minX, minY, maxX, maxY };
  }
}

/** The view transform that fits a box into a viewport with padding. */
export function fitTransform(
  box: { minX: number; minY: number; maxX: number; maxY: number },
  width: number,
  height: number,
  padding = 48,
): { x: number; y: number; k: number } {
  const w = Math.max(1, box.maxX - box.minX);
  const h = Math.max(1, box.maxY - box.minY);
  const k = Math.min(2, Math.max(0.15, Math.min((width - padding * 2) / w, (height - padding * 2) / h)));
  return {
    k,
    x: width / 2 - ((box.minX + box.maxX) / 2) * k,
    y: height / 2 - ((box.minY + box.maxY) / 2) * k,
  };
}

/** Text search over titles and paths, for highlighting. */
export function matchNodes(nodes: GraphNode[], query: string): Set<string> {
  const q = query.trim().toLowerCase();
  if (!q) return new Set();
  return new Set(
    nodes.filter((n) => n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)).map((n) => n.path),
  );
}

export type { GraphEdgeKind };
