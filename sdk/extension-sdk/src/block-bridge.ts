/**
 * A small script for editor block pages. Put it in a <script> tag in your block's
 * HTML; it talks to the Distral editor with postMessage:
 *
 *   distral.onInit(({ source, editable, theme }) => render(source));
 *   distral.onTheme((theme) => restyle(theme));
 *   distral.resize(document.body.scrollHeight);
 *   distral.update(newSource); // editable blocks only
 *
 * The editor loads blocks in a sandboxed iframe with no same-origin access, so
 * this is the only way a block and the page around it can talk.
 */
export const BLOCK_BRIDGE_SCRIPT = `(() => {
  const listeners = { init: [], theme: [] };
  let targetOrigin = '*';
  const send = (msg) => parent.postMessage(msg, targetOrigin);
  window.addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || typeof e.data.type !== 'string') return;
    if (typeof e.origin === 'string' && e.origin && e.origin !== 'null') {
      targetOrigin = e.origin;
    }
    if (e.data.type === 'distral:block:init') listeners.init.forEach((f) => f(e.data));
    if (e.data.type === 'distral:block:theme') listeners.theme.forEach((f) => f(e.data.theme));
  });
  window.distral = {
    onInit: (f) => listeners.init.push(f),
    onTheme: (f) => listeners.theme.push(f),
    resize: (height) => send({ type: 'distral:block:resize', height: Math.max(40, Math.min(4000, Math.ceil(height))) }),
    update: (source) => send({ type: 'distral:block:update', source: String(source) }),
  };
  window.addEventListener('load', () => send({ type: 'distral:block:ready' }));
})();`;

/** Wraps your block's body HTML in a page with the bridge script, ready to serve. */
export function blockPage(options: { title: string; body: string; style?: string; script?: string }): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const safeStyle = (options.style ?? '').replace(/<\/style/gi, '<\\/style');
  const safeScript = options.script ? options.script.replace(/<\/script/gi, '<\\/script') : '';
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(options.title)}</title>
<style>${safeStyle}</style></head>
<body>${options.body}
<script>${BLOCK_BRIDGE_SCRIPT}</script>
${safeScript ? `<script>${safeScript}</script>` : ''}
</body></html>`;
}
