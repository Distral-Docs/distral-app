/** The gateway's two small HTML pages: choose a workspace, and an error. No scripts, no external assets. */

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const STYLE = `
  :root { color-scheme: light dark; --ink:#16161a; --muted:#5f5f6b; --line:#d9d9de; --bg:#fafafa; --card:#fff; --accent:#5b33d1; --accent-ink:#fff; --bad:#b3261e; }
  @media (prefers-color-scheme: dark) { :root { --ink:#ececf1; --muted:#a0a0ab; --line:#33333a; --bg:#111114; --card:#1a1a1f; --accent:#a68dff; --accent-ink:#111114; --bad:#f5544a; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--ink);
         font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 24px; }
  main { width:100%; max-width:420px; background:var(--card); border:1px solid var(--line); border-radius:12px; padding:28px; }
  h1 { font-size:20px; margin:0 0 6px; }
  p { margin:0 0 16px; color:var(--muted); }
  label { display:block; font-weight:600; margin-bottom:6px; }
  .field { display:flex; align-items:center; border:1px solid var(--line); border-radius:8px; overflow:hidden; }
  .field input { flex:1; border:0; padding:10px 12px; font:inherit; background:transparent; color:inherit; min-width:0; }
  .field span { padding:10px 12px; color:var(--muted); border-left:1px solid var(--line); }
  button { margin-top:16px; width:100%; padding:10px 12px; border:0; border-radius:8px; background:var(--accent); color:var(--accent-ink); font:inherit; font-weight:600; cursor:pointer; }
  .error { color:var(--bad); margin:12px 0 0; }
  .note { font-size:13px; margin:16px 0 0; }
`;

function layout(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

export function workspacePage(opts: {
  requestId: string;
  clientName: string;
  /** Parent domain shown after the name, such as cloud.distral.app. */
  domain: string;
  workspace?: string;
  error?: string;
}): string {
  return layout(
    'Connect to Distral',
    `<h1>Connect ${escape(opts.clientName)} to Distral</h1>
<p>Enter your Distral workspace. You'll sign in on your workspace's own page next.</p>
<form method="post" action="/oauth/authorize/continue">
  <input type="hidden" name="request_id" value="${escape(opts.requestId)}">
  <label for="workspace">Workspace</label>
  <div class="field"><input id="workspace" name="workspace" autocomplete="organization" autocapitalize="none" spellcheck="false" required
    pattern="[a-zA-Z0-9-]{1,63}" value="${escape(opts.workspace ?? '')}" autofocus><span>.${escape(opts.domain)}</span></div>
  ${opts.error ? `<p class="error" role="alert">${escape(opts.error)}</p>` : ''}
  <button type="submit">Continue</button>
</form>
<p class="note">Requests from ${escape(opts.clientName)} pass through Distral's connection service on their way to your workspace. Their content is never stored.</p>`,
  );
}

export function errorPage(title: string, message: string): string {
  return layout(title, `<h1>${escape(title)}</h1><p>${escape(message)}</p>`);
}

/** CSP for the pages: inline style only, and a form that may continue to the person's Distral. */
export function pageCsp(baseUrl: string): string {
  const http = baseUrl.startsWith('http://') ? ' http:' : '';
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `form-action 'self' https:${http}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}
