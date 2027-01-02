import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowRight,
  Crosshair,
  ExternalLink,
  Maximize2,
  Minus,
  Network,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api, type GraphEdge, type GraphNode, type GraphResponse, type Ontology } from '../api';
import { formatSpaceName, reducedMotion } from '../ui/platform';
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
  placeLabels,
  shortTitle,
  textWidth,
  typeColor,
  type GraphFilters,
} from '../ui/graph-logic';
import { useDeveloperMode } from './DeveloperMode';
import { PropertiesReport } from './PropertiesReport';
import { EmptyStateCard, ErrorRecoveryBanner, ListViewSkeleton } from './UiStates';

type Transform = { x: number; y: number; k: number };

function describeEdge(edge: GraphEdge): string {
  if (edge.kind === 'relation') return (edge.rel ?? '').replace(/_/g, ' ');
  if (edge.kind === 'wikilink') return 'links to';
  return edge.kind;
}

/**
 * The knowledge graph: every page you can read and the links between them,
 * typed relations first. Filter by page type, relation or workspace, focus on
 * one page's neighbourhood, and open pages from the side panel. A list view
 * gives the same information in a table for keyboard and screen reader use.
 */
export function GraphView({
  initialFocus,
  onOpenPage,
  onFocusChange,
}: {
  initialFocus?: string;
  onOpenPage: (path: string) => void;
  /** Lets the app keep the focused page in the address bar. */
  onFocusChange?: (path: string | null) => void;
}) {
  const developerMode = useDeveloperMode();
  const [data, setData] = useState<GraphResponse | null>(null);
  const [ontology, setOntology] = useState<Ontology | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState<GraphFilters>(NO_FILTERS);
  const [selected, setSelected] = useState<string | null>(initialFocus ?? null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'graph' | 'list' | 'properties'>('graph');
  const [showUnresolved, setShowUnresolved] = useState(false);
  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, k: 1 });
  const [, setTick] = useState(0);
  const [size, setSize] = useState({ width: 800, height: 560 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<ForceLayout | null>(null);
  const frameRef = useRef<number | null>(null);
  const fittedRef = useRef(false);
  const userInteractedRef = useRef(false);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const lastTapRef = useRef<{ path: string; time: number } | null>(null);
  const dragRef = useRef<
    | { kind: 'pan'; startX: number; startY: number; origin: Transform; moved: boolean }
    | { kind: 'node'; path: string; startX: number; startY: number; moved: boolean }
    | null
  >(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [graph, schema] = await Promise.all([api.graph(), api.schema().catch(() => null)]);
      setData(graph);
      setOntology(schema?.ontology ?? null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'The graph could not be loaded.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (initialFocus) {
      setSelected(initialFocus);
      setFilters((f) => ({ ...f, focus: f.focus ? { ...f.focus, path: initialFocus } : f.focus }));
    }
  }, [initialFocus]);

  const model = useMemo(() => (data ? buildGraphModel(data, filters) : null), [data, filters]);
  const facets = useMemo(() => (data ? graphFacets(data) : null), [data]);
  // From every link in the wiki, not only the ones shown, so filtering never recolours a relation.
  const lineStyles = useMemo(() => edgeStyles((facets?.edgeKeys ?? []).map((k) => k.key)), [facets]);
  const byPath = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.path, n])), [data]);
  const matches = useMemo(() => matchNodes(model?.nodes ?? [], query), [model, query]);
  // The canvas only exists once there is something to draw; effects that attach to it wait for this.
  const canvasReady = Boolean(model && model.nodes.length > 0);
  const sortedNodes = useMemo(
    () => [...(model?.nodes ?? [])].sort((a, b) => a.title.localeCompare(b.title)),
    [model],
  );

  // Measure the canvas and keep the graph framed on resize until the user pans/zooms manually.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const nextW = Math.max(320, entry.contentRect.width);
      const nextH = Math.max(360, entry.contentRect.height);
      sizeRef.current = { width: nextW, height: nextH };
      setSize({ width: nextW, height: nextH });
      if (!userInteractedRef.current && layoutRef.current) {
        setTransform(fitTransform(layoutRef.current.bounds(), nextW, Math.max(240, nextH - 32)));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [mode, canvasReady]);

  const fit = useCallback(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    userInteractedRef.current = false;
    setTransform(fitTransform(layout.bounds(), sizeRef.current.width, Math.max(240, sizeRef.current.height - 32)));
  }, []);

  // (Re)build the layout when the visible graph changes, keeping known positions.
  useEffect(() => {
    if (!model || mode !== 'graph') return;
    if (!layoutRef.current) layoutRef.current = new ForceLayout(model.nodes, model.edges);
    else layoutRef.current.setGraph(model.nodes, model.edges);
    const layout = layoutRef.current;
    const fitNow = () => {
      const { width, height } = sizeRef.current;
      setTransform(fitTransform(layout.bounds(), width, Math.max(240, height - 32)));
    };
    userInteractedRef.current = false;
    if (!fittedRef.current) setTransform({ x: sizeRef.current.width / 2, y: sizeRef.current.height / 2, k: 1 });
    const reduceMotion = reducedMotion();
    if (reduceMotion || model.nodes.length > 600) {
      layout.settle(reduceMotion ? 400 : 250);
      setTick((t) => t + 1);
      fitNow();
      fittedRef.current = true;
      return;
    }
    let frames = 0;
    const run = () => {
      for (let i = 0; i < 3; i++) layout.step();
      frames++;
      setTick((t) => t + 1);
      if (frames === 25 && !userInteractedRef.current) {
        fittedRef.current = true;
        fitNow();
      }
      if (layout.alpha > 0.02) frameRef.current = requestAnimationFrame(run);
      else if (!userInteractedRef.current) {
        fittedRef.current = true;
        fitNow();
      }
    };
    frameRef.current = requestAnimationFrame(run);
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, mode]);

  const reheat = () => {
    const layout = layoutRef.current;
    if (!layout) return;
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    layout.alpha = Math.max(layout.alpha, 0.3);
    if (reducedMotion()) {
      layout.settle(400);
      setTick((t) => t + 1);
      return;
    }
    const run = () => {
      for (let i = 0; i < 2; i++) layout.step();
      setTick((t) => t + 1);
      if (layout.alpha > 0.02) frameRef.current = requestAnimationFrame(run);
    };
    frameRef.current = requestAnimationFrame(run);
  };

  function select(path: string | null) {
    setSelected(path);
    onFocusChange?.(path);
  }

  function zoomBy(factor: number, cx = sizeRef.current.width / 2, cy = sizeRef.current.height / 2) {
    userInteractedRef.current = true;
    setTransform((t) => {
      const k = Math.min(4, Math.max(0.1, t.k * factor));
      const ratio = k / t.k;
      return { k, x: cx - (cx - t.x) * ratio, y: cy - (cy - t.y) * ratio };
    });
  }

  function toGraph(clientX: number, clientY: number) {
    const rect = wrapRef.current!.getBoundingClientRect();
    return { x: (clientX - rect.left - transform.x) / transform.k, y: (clientY - rect.top - transform.y) / transform.k };
  }

  // Wheel zoom must be non-passive to stop the page scrolling.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomBy(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, size, canvasReady]);

  function onBackgroundPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, origin: transform, moved: false };
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === 'pan') {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) {
        drag.moved = true;
        userInteractedRef.current = true;
      }
      setTransform({ ...drag.origin, x: drag.origin.x + dx, y: drag.origin.y + dy });
    } else {
      const p = layoutRef.current?.points.get(drag.path);
      if (!p) return;
      if (!drag.moved && Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) <= 3) return;
      const g = toGraph(e.clientX, e.clientY);
      p.x = g.x;
      p.y = g.y;
      p.fixed = true;
      drag.moved = true;
      userInteractedRef.current = true;
      setTick((t) => t + 1);
    }
  }

  function onPointerUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.kind === 'pan' && !drag.moved) select(null);
    if (drag.kind === 'node' && drag.moved) reheat();
    if (drag.kind === 'node' && !drag.moved) {
      // Pointer capture sends the release to the canvas, so taps and double taps are told apart here.
      const now = Date.now();
      const last = lastTapRef.current;
      if (last && last.path === drag.path && now - last.time < 400) {
        lastTapRef.current = null;
        onOpenPage(drag.path);
      } else {
        lastTapRef.current = { path: drag.path, time: now };
        select(drag.path);
      }
    }
  }

  const focusDepth = filters.focus?.depth ?? 0;
  function setFocusDepth(depth: number) {
    setFilters((f) => ({ ...f, focus: depth > 0 && selected ? { path: selected, depth } : null }));
    fittedRef.current = false;
  }

  function toggle(set: 'hiddenTypes' | 'hiddenEdges', key: string) {
    setFilters((f) => {
      const next = new Set(f[set]);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...f, [set]: next };
    });
  }

  // Keyboard on the canvas: arrows move between pages, Enter opens, +/- zoom, 0 fits.
  function onCanvasKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomBy(1.25);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomBy(0.8);
    } else if (e.key === '0') {
      e.preventDefault();
      fit();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      if (sortedNodes.length === 0) return;
      e.preventDefault();
      const idx = selected ? sortedNodes.findIndex((n) => n.path === selected) : -1;
      const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const next = sortedNodes[(idx + delta + sortedNodes.length) % sortedNodes.length]!;
      select(next.path);
      const p = layoutRef.current?.points.get(next.path);
      if (p) setTransform((t) => ({ ...t, x: size.width / 2 - p.x * t.k, y: size.height / 2 - p.y * t.k }));
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault();
      onOpenPage(selected);
    } else if (e.key === 'Escape' && selected) {
      e.preventDefault();
      select(null);
    }
  }

  if (loadError) {
    return (
      <div className="max-w-[880px] mx-auto px-6 sm:px-10 lg:px-12 pt-10">
        <ErrorRecoveryBanner message={`The graph didn’t load. ${loadError}`} onRetry={() => void load()} />
      </div>
    );
  }

  if (!data || !model || !facets) {
    return (
      <div className="max-w-5xl mx-auto px-6 sm:px-10 py-9">
        <ListViewSkeleton label="Loading the knowledge graph…" height="canvas" />
      </div>
    );
  }

  const selectedNode = selected ? byPath.get(selected) ?? null : null;
  const selectedLinks = selected ? linksOf(model.edges, selected) : null;
  const neighbors = new Set<string>();
  const activeId = hovered ?? selected;
  if (activeId) {
    for (const e of model.edges) {
      if (e.source === activeId) neighbors.add(e.target);
      if (e.target === activeId) neighbors.add(e.source);
    }
  }
  const dimOthers = Boolean(activeId) || matches.size > 0;
  const points = layoutRef.current?.points;
  // Names go on last, in screen space, the most linked pages first, and never over one another.
  const names = points
    ? placeLabels(
        model.nodes.flatMap((n) => {
          const p = points.get(n.path);
          if (!p) return [];
          const degree = model.degree.get(n.path) ?? 0;
          const near = neighbors.has(n.path);
          const match = matches.has(n.path);
          return [
            {
              id: n.path,
              text: shortTitle(n.title),
              x: p.x * transform.k + transform.x,
              y: p.y * transform.k + transform.y,
              r: drawnRadius(degree, transform.k) * transform.k,
              fontSize: n.path === selected ? 12.5 : 11,
              priority: degree + (near || match ? 10_000 : 0),
              always: n.path === selected || n.path === hovered,
            },
          ];
        }),
        size.width,
        size.height,
      )
    : [];
  const orphanCount = data.nodes.filter(
    (n) => !data.edges.some((e) => e.source === n.path || e.target === n.path),
  ).length;
  const typedCount = data.edges.filter((e) => e.kind === 'relation').length;
  const inverseName = (rel?: string) => (rel ? ontology?.relations[rel]?.inverse : undefined);

  const chip = (active: boolean) =>
    `inline-flex items-center gap-1.5 px-2 py-1 rounded-sm text-xs hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
      active
        ? 'text-[var(--ink-primary)]'
        : 'text-[var(--ink-muted)] line-through decoration-[var(--ink-faint)]'
    }`;

  const detailsPanel = selectedNode && selectedLinks && (
    <aside
      aria-label="Selected page"
      className="lg:w-[300px] shrink-0 p-4 lg:pr-0 space-y-4 self-start"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p aria-live="polite" className="text-base font-semibold text-[var(--ink-primary)] break-words">
            {selectedNode.title}
          </p>
          {developerMode && (
            <p className="text-2xs font-mono text-[var(--ink-muted)] break-all">{selectedNode.path}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => select(null)}
          aria-label="Close page details"
          className="p-1 rounded-sm text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5 text-2xs">
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
          <span className="w-2 h-2 rounded-full" style={{ background: typeColor(selectedNode.page_type) }} aria-hidden="true" />
          {selectedNode.page_type}
        </span>
        <span className="px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">{selectedNode.status}</span>
        <span className="px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">{selectedNode.workspace}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onOpenPage(selectedNode.path)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-xs font-medium btn-lit cursor-pointer"
        >
          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          Open page
        </button>
        <button
          type="button"
          onClick={() => setFocusDepth(focusDepth > 0 ? 0 : 1)}
          aria-pressed={focusDepth > 0}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-xs font-medium border border-[var(--border-default)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
          {focusDepth > 0 ? 'Show whole graph' : 'Show nearby only'}
        </button>
      </div>
      {[
        { title: 'Links from this page', list: selectedLinks.outgoing, other: (e: GraphEdge) => e.target, outgoing: true },
        { title: 'Links to this page', list: selectedLinks.incoming, other: (e: GraphEdge) => e.source, outgoing: false },
      ].map((group) => (
        <div key={group.title}>
          <h3 className="text-xs font-medium text-[var(--ink-muted)] mb-1">
            {group.title} ({group.list.length})
          </h3>
          {group.list.length === 0 ? (
            <p className="text-xs text-[var(--ink-muted)]">None shown.</p>
          ) : (
            <ul className="space-y-0.5">
              {group.list.map((e, i) => {
                const other = byPath.get(group.other(e));
                const label = group.outgoing
                  ? describeEdge(e)
                  : e.kind === 'relation'
                    ? (inverseName(e.rel) ?? `${describeEdge(e)} (from)`).replace(/_/g, ' ')
                    : e.kind === 'wikilink'
                      ? 'linked from'
                      : describeEdge(e);
                return (
                  <li key={`${e.source}-${e.target}-${e.kind}-${e.rel ?? ''}-${i}`}>
                    <button
                      type="button"
                      onClick={() => select(group.other(e))}
                      className="w-full text-left flex items-center gap-1.5 px-1.5 py-1 rounded-sm hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span
                        className={`shrink-0 text-2xs px-1.5 py-0.5 rounded-sm ${
                          e.kind === 'relation'
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                        }`}
                      >
                        {label}
                      </span>
                      <ArrowRight className="w-3 h-3 shrink-0 text-[var(--ink-faint)]" aria-hidden="true" />
                      <span className="min-w-0 truncate text-xs text-[var(--ink-primary)]">
                        {other?.title ?? group.other(e)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </aside>
  );

  return (
    <div className="px-6 lg:px-8 pt-10 pb-6 space-y-5 lg:h-full lg:flex lg:flex-col">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div>
          <h1 id="graph-heading" tabIndex={-1} className="text-xl font-semibold tracking-[-0.025em] leading-tight text-[var(--ink-primary)] focus:outline-none">
            Knowledge graph
          </h1>
          <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
            {data.nodes.length} pages and {data.edges.length} links, {typedCount} of them typed.
            {orphanCount > 0 && ` ${orphanCount} ${orphanCount === 1 ? 'page has' : 'pages have'} no links.`}
            {data.unresolved.length > 0 && (
              <>
                {' '}
                <button
                  type="button"
                  onClick={() => setShowUnresolved((v) => !v)}
                  aria-expanded={showUnresolved}
                  className="underline decoration-dotted text-[var(--status-amber)] cursor-pointer"
                >
                  {data.unresolved.length} broken {data.unresolved.length === 1 ? 'link' : 'links'}
                </button>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label
            className={`${mode === 'properties' ? 'hidden' : 'inline-flex'} items-center gap-1.5 px-2.5 py-1.5 rounded-sm border border-[var(--border-default)] bg-[var(--bg-card)] focus-within:border-[var(--accent)]`}
          >
            <Search className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
            <span className="sr-only">Find a page in the graph</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const first = sortedNodes.find((n) => matches.has(n.path));
                  if (first) select(first.path);
                }
              }}
              placeholder="Find a page"
              className="bg-transparent text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none w-36 sm:w-48"
            />
          </label>
          <div role="group" aria-label="Graph layout" className="inline-flex rounded-sm bg-[var(--bg-subtle)] p-0.5">
            {(['graph', 'list', 'properties'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                aria-pressed={mode === m}
                className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-sm cursor-pointer ${
                  mode === m ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]' : 'text-[var(--ink-secondary)]'
                }`}
              >
                {{ graph: 'Graph', list: 'List', properties: 'Properties' }[m]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {showUnresolved && (
        <div className="rounded-lg bg-[var(--status-amber-bg)] p-4 text-xs text-[var(--ink-secondary)]">
          <p className="font-medium text-[var(--ink-primary)] mb-1">Links that point at pages that don’t exist</p>
          <ul className="space-y-0.5 max-h-40 overflow-auto app-scroll">
            {data.unresolved.map((u, i) => (
              <li key={i}>
                <button type="button" onClick={() => onOpenPage(u.source)} className="underline decoration-dotted cursor-pointer">
                  {byPath.get(u.source)?.title ?? u.source}
                </button>{' '}
                links to <span className="font-mono">{u.target}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Filters for the graph and its list; the properties report has its own. */}
      <div className={`${mode === 'properties' ? 'hidden' : 'flex'} flex-wrap items-center gap-x-6 gap-y-2`}>
        <div role="group" aria-label="Page types" className="-ml-2 flex flex-wrap items-center">
          {facets.types.map(({ type, count }) => {
            const on = !filters.hiddenTypes.has(type);
            return (
              <button key={type} type="button" aria-pressed={on} onClick={() => toggle('hiddenTypes', type)} className={chip(on)}>
                <span className="w-2 h-2 rounded-full" style={{ background: typeColor(type), opacity: on ? 1 : 0.35 }} aria-hidden="true" />
                {formatSpaceName(type)} <span className="text-[var(--ink-muted)]">{count}</span>
              </button>
            );
          })}
        </div>
        {facets.edgeKeys.length > 0 && (
          <div role="group" aria-label="Link kinds" className="flex flex-wrap items-center">
            {facets.edgeKeys.map(({ key, count }) => {
              const on = !filters.hiddenEdges.has(key);
              return (
                <button key={key} type="button" aria-pressed={on} onClick={() => toggle('hiddenEdges', key)} className={chip(on)}>
                  <svg width="18" height="6" aria-hidden="true">
                    <line
                      x1="0"
                      y1="3"
                      x2="18"
                      y2="3"
                      strokeWidth="2"
                      stroke={lineStyles.get(key)?.stroke}
                      strokeDasharray={lineStyles.get(key)?.dash}
                    />
                  </svg>
                  {edgeKeyLabel(key)} <span className="text-[var(--ink-muted)]">{count}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--ink-secondary)]">
          {facets.workspaces.length > 1 && (
            <label className="inline-flex items-center gap-1.5">
              Workspace
              <select
                value={filters.workspace ?? ''}
                onChange={(e) => setFilters((f) => ({ ...f, workspace: e.target.value || null }))}
                className="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1.5 py-0.5 cursor-pointer"
              >
                <option value="">All</option>
                {facets.workspaces.map((w) => (
                  <option key={w} value={w}>
                    {formatSpaceName(w)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={filters.hideOrphans}
              onChange={(e) => setFilters((f) => ({ ...f, hideOrphans: e.target.checked }))}
              className="accent-[var(--accent)]"
            />
            Hide unlinked pages
          </label>
          {selected && (
            <label className="inline-flex items-center gap-1.5">
              Around the selected page
              <select
                value={focusDepth}
                onChange={(e) => setFocusDepth(Number(e.target.value))}
                className="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1.5 py-0.5 cursor-pointer"
              >
                <option value={0}>Whole graph</option>
                <option value={1}>1 link away</option>
                <option value={2}>2 links away</option>
                <option value={3}>3 links away</option>
              </select>
            </label>
          )}
        </div>
      </div>

      {mode !== 'properties' && data.nodes.length > 0 && data.edges.length === 0 && (
        <div
          role="status"
          className="px-3.5 py-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-xs text-[var(--ink-secondary)] flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            No links between pages yet. Type <code className="px-1 py-0.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono">[[</code> inside any page to connect related docs.
          </span>
          {data.nodes[0] && (
            <button
              type="button"
              onClick={() => onOpenPage(data.nodes[0]!.path)}
              className="text-[var(--accent)] font-medium hover:underline cursor-pointer shrink-0"
            >
              Open {data.nodes[0].title}
            </button>
          )}
        </div>
      )}

      {mode === 'properties' && data.nodes.length > 0 ? (
        <PropertiesReport
          ontology={ontology}
          pageTypes={facets.types.map(({ type }) => type)}
          spaces={facets.workspaces}
          onOpenPage={onOpenPage}
        />
      ) : model.nodes.length === 0 ? (
        <EmptyStateCard
          icon={<Network className="w-5 h-5" aria-hidden="true" />}
          title={data.nodes.length === 0 ? 'No pages in your graph yet' : 'Filters hide every page'}
          description={
            data.nodes.length === 0
              ? 'Pages and the links between them appear here automatically as you write and connect docs.'
              : 'Turn a page type or link filter back on to see matching pages.'
          }
        />
      ) : mode === 'list' ? (
        <div className="flex flex-col lg:flex-row gap-4">
          <div className="flex-1 min-w-0 overflow-x-auto">
            <table className="w-full text-xs">
              <caption className="sr-only">Pages and their links, filtered as above</caption>
              <thead className="text-left text-xs text-[var(--ink-muted)]">
                <tr>
                  <th scope="col" className="pr-6 py-2 font-medium">Page</th>
                  <th scope="col" className="pr-6 py-2 font-medium">Type</th>
                  <th scope="col" className="pr-6 py-2 font-medium">Links from</th>
                  <th scope="col" className="pr-6 py-2 font-medium">Links to</th>
                </tr>
              </thead>
              <tbody>
                {sortedNodes.map((n) => {
                  const l = linksOf(model.edges, n.path);
                  const isMatch = matches.size === 0 || matches.has(n.path);
                  return (
                    <tr
                      key={n.path}
                      className={`border-t border-[var(--border-subtle)] ${selected === n.path ? 'bg-[var(--accent-soft)]' : ''} ${
                        isMatch ? '' : 'opacity-50'
                      }`}
                    >
                      <th scope="row" className="pr-6 py-2.5 align-top text-left font-normal">
                        <button
                          type="button"
                          onClick={() => select(n.path)}
                          aria-pressed={selected === n.path}
                          className="text-left font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
                        >
                          {n.title}
                        </button>
                      </th>
                      <td className="pr-6 py-2.5 align-top">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full" style={{ background: typeColor(n.page_type) }} aria-hidden="true" />
                          {formatSpaceName(n.page_type)}
                        </span>
                      </td>
                      <td className="pr-6 py-2.5 align-top text-[var(--ink-secondary)]">
                        {l.outgoing.map((e) => `${describeEdge(e)} ${byPath.get(e.target)?.title ?? e.target}`).join('; ') || 'None'}
                      </td>
                      <td className="pr-6 py-2.5 align-top text-[var(--ink-secondary)]">
                        {l.incoming.map((e) => `${byPath.get(e.source)?.title ?? e.source} (${describeEdge(e)})`).join('; ') || 'None'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {detailsPanel}
        </div>
      ) : (
        <div className="flex flex-col lg:flex-row gap-4 lg:flex-1 lg:min-h-[320px]">
          <div
            ref={wrapRef}
            tabIndex={0}
            role="application"
            aria-roledescription="knowledge graph"
            aria-label={`Knowledge graph with ${model.nodes.length} pages and ${model.edges.length} links. Arrow keys move between pages, Enter opens the selected page, plus and minus zoom, 0 fits the graph. The list view shows the same links as a table.`}
            onKeyDown={onCanvasKeyDown}
            className="relative flex-1 min-w-0 h-[62vh] min-h-[380px] lg:h-full lg:min-h-0 rounded-lg bg-[var(--bg-graph)] overflow-hidden focus-visible:outline-2 focus-visible:outline-[var(--accent)] touch-none select-none"
          >
            <svg
              width={size.width}
              height={size.height}
              onPointerDown={onBackgroundPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              className="block cursor-grab active:cursor-grabbing"
              aria-hidden="true"
            >
              <defs>
                <marker id="graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
                </marker>
              </defs>
              <g transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
                {points &&
                  model.edges.map((e, i) => {
                    const a = points.get(e.source);
                    const b = points.get(e.target);
                    if (!a || !b) return null;
                    const style = lineStyles.get(edgeKey(e))!;
                    const touches = activeId && (e.source === activeId || e.target === activeId);
                    const faded = dimOthers && !touches && !(matches.has(e.source) && matches.has(e.target));
                    const rb = drawnRadius(model.degree.get(e.target) ?? 0, transform.k);
                    const dx = b.x - a.x;
                    const dy = b.y - a.y;
                    const d = Math.hypot(dx, dy) || 1;
                    const x2 = b.x - (dx / d) * (rb + 2);
                    const y2 = b.y - (dy / d) * (rb + 2);
                    // The relation's name needs a line long enough to sit on; the side panel lists it either way.
                    const showLabel =
                      e.kind === 'relation' &&
                      (touches || transform.k > 1.6) &&
                      d * transform.k > textWidth(describeEdge(e), 10) + 28;
                    return (
                      <g key={`${e.source}|${e.target}|${edgeKey(e)}|${i}`} opacity={faded ? 0.12 : touches ? 1 : 0.7}>
                        <line
                          x1={a.x}
                          y1={a.y}
                          x2={x2}
                          y2={y2}
                          stroke={style.stroke}
                          strokeWidth={(touches ? style.width + 0.8 : style.width) / Math.sqrt(transform.k)}
                          strokeDasharray={style.dash}
                          markerEnd={e.kind === 'relation' || e.kind === 'supersedes' ? 'url(#graph-arrow)' : undefined}
                        />
                        {showLabel && (
                          <text
                            x={(a.x + x2) / 2}
                            y={(a.y + y2) / 2 - 3}
                            textAnchor="middle"
                            fontSize={10 / transform.k}
                            fill={style.stroke}
                            stroke="var(--bg-card)"
                            strokeWidth={3 / transform.k}
                            paintOrder="stroke"
                          >
                            {describeEdge(e)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                {points &&
                  model.nodes.map((n: GraphNode) => {
                    const p = points.get(n.path);
                    if (!p) return null;
                    const r = drawnRadius(model.degree.get(n.path) ?? 0, transform.k);
                    const isSel = n.path === selected;
                    const isNear = neighbors.has(n.path);
                    const isMatch = matches.has(n.path);
                    const faded = dimOthers && !isSel && !isNear && n.path !== activeId && !isMatch;
                    return (
                      <g
                        key={n.path}
                        transform={`translate(${p.x},${p.y})`}
                        opacity={faded ? 0.2 : 1}
                        className="cursor-pointer"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          (e.currentTarget.ownerSVGElement as Element | null)?.setPointerCapture(e.pointerId);
                          dragRef.current = { kind: 'node', path: n.path, startX: e.clientX, startY: e.clientY, moved: false };
                        }}
                        onPointerEnter={() => setHovered(n.path)}
                        onPointerLeave={() => setHovered((h) => (h === n.path ? null : h))}
                      >
                        {(isSel || isMatch) && (
                          <circle r={r + 4 / transform.k} fill="none" stroke={isSel ? 'var(--ink-primary)' : 'var(--status-amber)'} strokeWidth={2 / transform.k} />
                        )}
                        <circle
                          r={r}
                          fill={typeColor(n.page_type)}
                          stroke="var(--bg-card)"
                          strokeWidth={1.5 / Math.max(1, transform.k)}
                          opacity={n.status === 'archived' || n.status === 'superseded' ? 0.55 : 1}
                        />
                      </g>
                    );
                  })}
              </g>
              <g className="pointer-events-none">
                {names.map((l) => (
                  <text
                    key={l.id}
                    x={l.x}
                    y={l.y}
                    dy="0.35em"
                    textAnchor="middle"
                    fontSize={l.fontSize}
                    fontWeight={l.id === selected ? 600 : 400}
                    fill="var(--ink-primary)"
                    stroke="var(--bg-graph)"
                    strokeWidth={3}
                    paintOrder="stroke"
                    opacity={dimOthers && l.id !== activeId && !neighbors.has(l.id) && !matches.has(l.id) ? 0.35 : 1}
                  >
                    {l.text}
                  </text>
                ))}
              </g>
            </svg>

            <div className="absolute right-2 bottom-2 flex flex-col gap-1">
              {[
                { label: 'Zoom in', icon: Plus, run: () => zoomBy(1.25) },
                { label: 'Zoom out', icon: Minus, run: () => zoomBy(0.8) },
                { label: 'Fit graph to view', icon: Maximize2, run: fit },
              ].map(({ label, icon: Icon, run }) => (
                <button
                  key={label}
                  type="button"
                  onClick={run}
                  aria-label={label}
                  title={label}
                  className="p-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              ))}
            </div>
            {!selected && (
              <p className="absolute left-3 bottom-2 text-2xs text-[var(--ink-muted)] pointer-events-none">
                Click a page to see its links, double-click to open it, drag to move
              </p>
            )}
          </div>
          {detailsPanel}
        </div>
      )}
    </div>
  );
}
