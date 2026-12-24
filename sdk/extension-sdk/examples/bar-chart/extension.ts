/**
 * Bar chart block: a chart drawn from `label: value` lines, editable in place. Shows an editor
 * block, the bridge script and an editable block sending its source back.
 *
 * In a page it is stored as plain Markdown:
 *
 * ```ext:example.bar-chart/bar
 * Q1: 120
 * Q2: 190
 * ```
 */
import { blockPage, createExtensionHandler, defineExtension, type ExtensionHandlerOptions } from '@distral/extension-sdk';

export const manifest = defineExtension({
  api_version: 'distral.extension/v1',
  id: 'example.bar-chart',
  name: 'Bar chart',
  version: '0.1.0',
  description: 'Bar charts from a few lines of text, drawn in the page.',
  publisher: { name: 'Example' },
  engines: { distral: '>=0.17.0' },
  // A block needs no permission: it only sees the source of its own fence.
  permissions: [],
  runtime: { type: 'http', base_url: process.env.PUBLIC_URL ?? 'http://localhost:4002' },
  contributes: {
    blocks: [
      {
        name: 'bar',
        title: 'Bar chart',
        description: 'A bar chart from "label: value" lines',
        render_path: '/blocks/bar',
        default_height: 180,
        initial_source: 'Q1: 120\nQ2: 190\nQ3: 240',
        editable: true,
      },
    ],
  },
});

/** Reads `label: value` lines; anything else is skipped. Exported for tests. */
export function parseBars(source: string): Array<{ label: string; value: number }> {
  const out: Array<{ label: string; value: number }> = [];
  for (const line of source.split(/\r?\n/)) {
    const m = /^\s*(.+?)\s*:\s*(-?\d+(?:\.\d+)?)\s*$/.exec(line);
    if (m) out.push({ label: m[1]!, value: Number(m[2]) });
  }
  return out;
}

const style = `
  body { margin: 0; padding: 14px 16px; font: 13px system-ui, sans-serif; color: #1f2937; }
  body.dark { color: #e5e7eb; }
  .row { display: flex; align-items: center; gap: 10px; margin: 6px 0; }
  .label { width: 72px; color: #6b7280; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { height: 18px; border-radius: 4px; background: #6d4aff; min-width: 2px; }
  .value { font-variant-numeric: tabular-nums; }
  .empty { color: #6b7280; }
  button { margin-top: 8px; font: inherit; padding: 2px 8px; }
`;

// Runs inside the sandboxed frame. parseBars is repeated here as plain JavaScript because the
// page can't import modules from elsewhere (its CSP allows inline scripts only).
const script = `
  const parse = (src) => src.split(/\\r?\\n/).map((l) => /^\\s*(.+?)\\s*:\\s*(-?\\d+(?:\\.\\d+)?)\\s*$/.exec(l)).filter(Boolean).map((m) => ({ label: m[1], value: Number(m[2]) }));
  let source = '';
  let editable = false;
  const chart = document.getElementById('chart');
  function render() {
    const bars = parse(source);
    chart.textContent = '';
    if (!bars.length) { chart.innerHTML = '<p class="empty">Add lines like <code>Q1: 120</code>.</p>'; }
    const max = Math.max(1, ...bars.map((b) => Math.abs(b.value)));
    for (const b of bars) {
      const row = document.createElement('div'); row.className = 'row';
      const label = document.createElement('span'); label.className = 'label'; label.textContent = b.label;
      const bar = document.createElement('div'); bar.className = 'bar'; bar.style.width = (280 * Math.abs(b.value) / max) + 'px';
      const value = document.createElement('span'); value.className = 'value'; value.textContent = String(b.value);
      row.append(label, bar, value); chart.append(row);
    }
    document.getElementById('sort').hidden = !editable || bars.length < 2;
    distral.resize(document.body.scrollHeight);
  }
  document.getElementById('sort').addEventListener('click', () => {
    source = parse(source).sort((a, b) => b.value - a.value).map((b) => b.label + ': ' + b.value).join('\\n');
    distral.update(source);
    render();
  });
  distral.onInit((m) => { source = m.source; editable = m.editable; document.body.className = m.theme; render(); });
  distral.onTheme((t) => { document.body.className = t; });
`;

export function createHandler(options: { secret: ExtensionHandlerOptions['secret'] }) {
  return createExtensionHandler({
    manifest,
    secret: options.secret,
    blocks: {
      bar: blockPage({
        title: 'Bar chart',
        style,
        body: '<div id="chart"></div><button id="sort" type="button" hidden>Sort largest first</button>',
        script,
      }),
    },
  });
}
