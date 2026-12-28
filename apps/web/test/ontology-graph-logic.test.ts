import { describe, expect, it } from 'vitest';
import type { GraphResponse, Ontology } from '../src/api';
import {
  addMissingSections,
  cleanRelations,
  parsePropertyInput,
  propertyFieldsFor,
  quickCheckProperty,
  relationsFrom,
  relationsOverMax,
  requiredSectionStatus,
  targetAllowed,
  undeclaredProperties,
} from '../src/ui/ontology-logic';
import {
  ForceLayout,
  NO_FILTERS,
  buildGraphModel,
  drawnRadius,
  edgeKey,
  edgeKeyLabel,
  edgeStyles,
  fitTransform,
  graphFacets,
  linksOf,
  matchNodes,
  neighborhood,
  placeLabels,
  shortTitle,
  textWidth,
} from '../src/ui/graph-logic';
import { parseUrl, routeToUrl } from '../src/ui/routes';

const ontology: Ontology = {
  version: 1,
  enforcement: 'reject',
  types: {
    decision: {
      properties: {
        decision_status: { type: 'enum', values: ['proposed', 'accepted'] },
        decided_on: { type: 'date' },
        owner: { type: 'string' },
        supersedes_page: { type: 'page_ref' },
      },
      required_properties: ['decision_status'],
      additional_properties: false,
      required_sections: ['Context', 'Decision'],
    },
    spec: { properties: {}, required_properties: [], additional_properties: true, required_sections: [] },
  },
  relations: {
    depends_on: { from: ['*'], to: ['*'], inverse: 'needed_by' },
    decided_in: { from: ['spec'], to: ['decision'] },
    part_of: { from: ['*'], to: ['*'], max: 1 },
  },
};

describe('ontology-driven editor helpers', () => {
  it('lists required properties first, then by name', () => {
    expect(propertyFieldsFor(ontology, 'decision').map((f) => f.name)).toEqual([
      'decision_status',
      'decided_on',
      'owner',
      'supersedes_page',
    ]);
    expect(propertyFieldsFor(ontology, 'unknown')).toEqual([]);
    expect(propertyFieldsFor(null, 'decision')).toEqual([]);
  });

  it('finds properties the type does not declare', () => {
    expect(undeclaredProperties(ontology, 'decision', { owner: 'a', mood: 'x' })).toEqual(['mood']);
  });

  it('offers only relations the page type may start, and checks targets', () => {
    expect(relationsFrom(ontology, 'decision').map((r) => r.name)).toEqual(['depends_on', 'part_of']);
    expect(relationsFrom(ontology, 'spec').map((r) => r.name)).toEqual(['decided_in', 'depends_on', 'part_of']);
    expect(targetAllowed(ontology, 'decided_in', 'decision')).toBe(true);
    expect(targetAllowed(ontology, 'decided_in', 'spec')).toBe(false);
    expect(targetAllowed(ontology, 'not_declared', 'spec')).toBe(true);
  });

  it('parses typed input into stored values', () => {
    expect(parsePropertyInput({ type: 'number' }, '42')).toBe(42);
    expect(parsePropertyInput({ type: 'number' }, 'abc')).toBe('abc');
    expect(parsePropertyInput({ type: 'string_list' }, 'a, b ,,c')).toEqual(['a', 'b', 'c']);
    expect(parsePropertyInput({ type: 'string_list' }, ' , ')).toBeUndefined();
    expect(parsePropertyInput({ type: 'boolean' }, true)).toBe(true);
    expect(parsePropertyInput({ type: 'string' }, '   ')).toBeUndefined();
  });

  it('checks values instantly, the way the server words it', () => {
    const [status, date, , ref] = propertyFieldsFor(ontology, 'decision');
    const exists = (p: string) => p === 'wiki/a.md';
    expect(quickCheckProperty(status!, undefined, exists)).toMatch(/Required/);
    expect(quickCheckProperty(status!, 'maybe', exists)).toMatch(/one of: proposed, accepted/);
    expect(quickCheckProperty(status!, 'accepted', exists)).toBeNull();
    expect(quickCheckProperty(date!, '2026-12-15', exists)).toBeNull();
    expect(quickCheckProperty(date!, '15/12/2026', exists)).toMatch(/date/);
    expect(quickCheckProperty(ref!, 'wiki/b.md', exists)).toMatch(/existing page/);
    expect(quickCheckProperty(ref!, 'wiki/a.md', exists)).toBeNull();
  });

  it('marks required sections and ignores headings inside code fences', () => {
    const body = '## Context\n\ntext\n\n```\n## Decision\n```\n';
    expect(requiredSectionStatus(ontology, 'decision', body)).toEqual([
      { heading: 'Context', present: true },
      { heading: 'Decision', present: false },
    ]);
    expect(addMissingSections('Body\n\n', ['Decision'])).toBe('Body\n\n## Decision\n\n');
  });

  it('drops blank and duplicate relation rows and spots rows over the max', () => {
    const rows = [
      { rel: 'part_of', to: 'wiki/a.md' },
      { rel: 'part_of', to: 'wiki/b.md' },
      { rel: 'depends_on', to: '' },
      { rel: 'part_of', to: 'wiki/a.md' },
    ];
    expect(cleanRelations(rows)).toEqual([
      { rel: 'part_of', to: 'wiki/a.md' },
      { rel: 'part_of', to: 'wiki/b.md' },
    ]);
    expect(relationsOverMax(ontology, cleanRelations(rows))).toEqual(['part_of']);
  });
});

const node = (path: string, page_type = 'spec', workspace = 'default') => ({
  path,
  page_id: path,
  title: path.replace(/^wiki\//, '').replace(/\.md$/, ''),
  workspace,
  page_type,
  status: 'active',
  updated_at: '2026-12-15T00:00:00Z',
});

const graph: GraphResponse = {
  nodes: [node('wiki/a.md'), node('wiki/b.md', 'decision'), node('wiki/c.md'), node('wiki/d.md', 'spec', 'ops'), node('wiki/lonely.md')],
  edges: [
    { source: 'wiki/a.md', target: 'wiki/b.md', kind: 'relation', rel: 'decided_in' },
    { source: 'wiki/b.md', target: 'wiki/c.md', kind: 'wikilink' },
    { source: 'wiki/c.md', target: 'wiki/d.md', kind: 'related' },
  ],
  unresolved: [],
};

describe('knowledge graph helpers', () => {
  it('names edge kinds for the filter chips', () => {
    expect(edgeKey({ kind: 'relation', rel: 'depends_on' })).toBe('rel:depends_on');
    expect(edgeKey({ kind: 'wikilink' })).toBe('wikilink');
    expect(edgeKeyLabel('rel:depends_on')).toMatch(/depends on/);
  });

  it('walks a neighbourhood both ways', () => {
    expect([...neighborhood(graph.edges, 'wiki/b.md', 1)].sort()).toEqual(['wiki/a.md', 'wiki/b.md', 'wiki/c.md']);
    expect(neighborhood(graph.edges, 'wiki/a.md', 3).has('wiki/d.md')).toBe(true);
  });

  it('applies type, link, workspace, focus and orphan filters', () => {
    expect(buildGraphModel(graph, NO_FILTERS).nodes).toHaveLength(5);
    const noDecisions = buildGraphModel(graph, { ...NO_FILTERS, hiddenTypes: new Set(['decision']) });
    expect(noDecisions.nodes.map((n) => n.path)).not.toContain('wiki/b.md');
    expect(noDecisions.edges).toHaveLength(1);
    const noRel = buildGraphModel(graph, { ...NO_FILTERS, hiddenEdges: new Set(['rel:decided_in']) });
    expect(noRel.edges.map((e) => e.kind)).toEqual(['wikilink', 'related']);
    const ops = buildGraphModel(graph, { ...NO_FILTERS, workspace: 'ops' });
    expect(ops.nodes.map((n) => n.path)).toEqual(['wiki/d.md']);
    const focus = buildGraphModel(graph, { ...NO_FILTERS, focus: { path: 'wiki/a.md', depth: 1 } });
    expect(focus.nodes.map((n) => n.path).sort()).toEqual(['wiki/a.md', 'wiki/b.md']);
    const linked = buildGraphModel(graph, { ...NO_FILTERS, hideOrphans: true });
    expect(linked.nodes.map((n) => n.path)).not.toContain('wiki/lonely.md');
    expect(linked.degree.get('wiki/b.md')).toBe(2);
  });

  it('counts facets and splits a page’s links', () => {
    const facets = graphFacets(graph);
    expect(facets.types[0]).toEqual({ type: 'spec', count: 4 });
    expect(facets.edgeKeys[0]!.key).toBe('rel:decided_in');
    expect(facets.workspaces).toEqual(['default', 'ops']);
    const l = linksOf(graph.edges, 'wiki/b.md');
    expect(l.outgoing).toHaveLength(1);
    expect(l.incoming).toHaveLength(1);
    expect([...matchNodes(graph.nodes, 'LONE')]).toEqual(['wiki/lonely.md']);
  });

  it('lays out deterministically, keeps pinned points and fits the view', () => {
    const a = new ForceLayout(graph.nodes, graph.edges);
    const b = new ForceLayout(graph.nodes, graph.edges);
    a.settle(300);
    b.settle(300);
    expect(a.points.get('wiki/c.md')).toEqual(b.points.get('wiki/c.md'));
    const linkedDist = Math.hypot(
      a.points.get('wiki/a.md')!.x - a.points.get('wiki/b.md')!.x,
      a.points.get('wiki/a.md')!.y - a.points.get('wiki/b.md')!.y,
    );
    expect(linkedDist).toBeLessThan(200);
    const pin = a.points.get('wiki/a.md')!;
    pin.x = 500;
    pin.y = 500;
    pin.fixed = true;
    a.alpha = 0.5;
    a.step();
    expect(a.points.get('wiki/a.md')!.x).toBe(500);
    a.setGraph(graph.nodes.slice(0, 2), graph.edges);
    expect(a.points.size).toBe(2);
    expect(a.points.get('wiki/a.md')!.x).toBe(500);
    const t = fitTransform({ minX: -100, minY: -50, maxX: 100, maxY: 50 }, 600, 400);
    expect(t.x).toBeCloseTo(300);
    expect(t.y).toBeCloseTo(200);
  });

  it('routes the graph with an optional focus page', () => {
    expect(routeToUrl({ kind: 'graph' })).toBe('/graph');
    const url = routeToUrl({ kind: 'graph', focus: 'wiki/a b.md' });
    const u = new URL(url, 'http://x');
    expect(parseUrl(u.pathname, u.search)).toEqual({ kind: 'graph', focus: 'wiki/a b.md' });
    expect(parseUrl('/graph', '?focus=../x.md')).toEqual({ kind: 'graph' });
  });
});

describe('names and colours on the graph', () => {
  it('draws every relation in its own way, however many there are', () => {
    const keys = ['wikilink', 'related', ...Array.from({ length: 12 }, (_, i) => `rel:r${String(i).padStart(2, '0')}`)];
    const styles = edgeStyles(keys);
    const looks = keys.map((k) => `${styles.get(k)!.stroke} ${styles.get(k)!.dash ?? ''}`);
    expect(new Set(looks).size).toBe(keys.length);
    // The same relation keeps its colour whatever order the links arrive in.
    expect(edgeStyles([...keys].reverse())).toEqual(styles);
  });

  const at = (id: string, x: number, y: number, priority = 0, always = false) => ({
    id, text: `Page ${id}`, x, y, r: 6, fontSize: 11, priority, always,
  });

  it('never puts one name over another', () => {
    const crowd = Array.from({ length: 60 }, (_, i) => at(String(i), 60 + (i % 10) * 30, 60 + Math.floor(i / 10) * 25, i));
    const placed = placeLabels(crowd, 500, 400);
    expect(placed.length).toBeGreaterThan(5);
    expect(placed.length).toBeLessThan(60);
    const box = (l: (typeof placed)[number]) => ({ l: l.x - textWidth(l.text, 11) / 2, r: l.x + textWidth(l.text, 11) / 2, t: l.y - 6, b: l.y + 6 });
    for (const a of placed) {
      for (const b of placed) {
        if (a === b) continue;
        const [p, q] = [box(a), box(b)];
        expect(p.l < q.r && p.r > q.l && p.t < q.b && p.b > q.t).toBe(false);
      }
    }
  });

  it('names the most linked page first, and always the selected one', () => {
    const tight = [at('few', 30, 100, 1), at('many', 42, 100, 9)];
    const ids = placeLabels(tight, 160, 118).map((l) => l.id);
    expect(ids).toEqual(['many']);
    // The selected page is named even with no free place.
    expect(placeLabels([...tight, at('picked', 34, 100, 0, true)], 160, 118).map((l) => l.id)[0]).toBe('picked');
    // Off the canvas: nothing to name.
    expect(placeLabels([at('gone', -50, 10)], 200, 200)).toEqual([]);
  });

  it('keeps dots big enough to see and click when zoomed far out', () => {
    expect(drawnRadius(0, 0.2) * 0.2).toBeCloseTo(3);
    expect(drawnRadius(4, 1)).toBeCloseTo(drawnRadius(4, 2));
  });

  it('shortens long titles without cutting an emoji in half', () => {
    expect(shortTitle('Refunds')).toBe('Refunds');
    expect(shortTitle(`${'a'.repeat(30)}⛵⛵⛵`)).toBe(`${'a'.repeat(30)}⛵…`);
  });
});
