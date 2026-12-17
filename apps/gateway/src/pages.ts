/** The gateway's small HTML pages: choose Distral Cloud or your own server, confirm a server, and an error. No scripts, no external assets. */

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
  button.secondary { background:transparent; color:var(--ink); border:1px solid var(--line); }
  hr { border:0; border-top:1px solid var(--line); margin:24px 0; }
  .host { font: 600 17px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color:var(--ink); word-break:break-all;
          padding:10px 12px; border:1px solid var(--line); border-radius:8px; }
  .error { color:var(--bad); margin:12px 0 0; }
  .note { font-size:13px; margin:16px 0 0; }
`;

function layout(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><link rel="icon" type="image/png" href="/favicon.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

export function signInPage(opts: {
  requestId: string;
  clientName: string;
  /** Offer "Continue with Distral Cloud". */
  cloud: boolean;
  /** Offer the "your own server" form. */
  selfHosted: boolean;
  error?: string;
  server?: string;
  serverError?: string;
}): string {
  const cloud = opts.cloud
    ? `<form method="post" action="/oauth/authorize/continue">
  <input type="hidden" name="request_id" value="${escape(opts.requestId)}">
  <input type="hidden" name="cloud" value="yes">
  <button type="submit"${opts.serverError ? '' : ' autofocus'}>Continue with Distral Cloud</button>
</form>
${opts.error ? `<p class="error" role="alert">${escape(opts.error)}</p>` : ''}`
    : '';
  const own = opts.selfHosted
    ? `${opts.cloud ? '<hr>' : ''}
<form method="post" action="/oauth/authorize/continue">
  <input type="hidden" name="request_id" value="${escape(opts.requestId)}">
  <label for="server">${opts.cloud ? 'Or your own Distral server' : 'Your Distral server'}</label>
  <div class="field"><input id="server" name="server" type="text" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" required
    placeholder="docs.example.com" value="${escape(opts.server ?? '')}"${opts.serverError || !opts.cloud ? ' autofocus' : ''}></div>
  ${opts.serverError ? `<p class="error" role="alert">${escape(opts.serverError)}</p>` : ''}
  <button type="submit"${opts.cloud ? ' class="secondary"' : ''}>Continue with my server</button>
</form>`
    : '';
  const lead = opts.cloud
    ? 'Sign in to Distral Cloud, or use your own Distral server. You’ll sign in on Distral’s own page next.'
    : 'Enter your Distral server’s address. You’ll sign in on your server’s own page next.';
  return layout(
    'Connect to Distral',
    `<h1>Connect ${escape(opts.clientName)} to Distral</h1>
<p>${lead}</p>
${cloud}
${own}
<p class="note">Requests from ${escape(opts.clientName)} pass through Distral's connection service on their way to your Distral. Their content is never stored.</p>`,
  );
}

/** Asks the person to confirm the self-hosted server before they are sent to its sign-in page. */
export function confirmServerPage(opts: { requestId: string; clientName: string; server: string; host: string }): string {
  return layout(
    'Confirm your Distral server',
    `<h1>Connect to ${escape(opts.host)}?</h1>
<p>${escape(opts.clientName)} will read and write your knowledge on the Distral server at:</p>
<p class="host">${escape(opts.host)}</p>
<p>Only continue if this is your organization's server and you typed or chose this address yourself. If a link or a message sent you here, go back.</p>
<form method="post" action="/oauth/authorize/continue">
  <input type="hidden" name="request_id" value="${escape(opts.requestId)}">
  <input type="hidden" name="server" value="${escape(opts.server)}">
  <input type="hidden" name="confirmed" value="yes">
  <button type="submit">Yes, sign in at ${escape(opts.host)}</button>
</form>
<p class="note">You'll sign in on that server's own page. Requests then pass through Distral's connection service; their content is never stored.</p>`,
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
    "img-src 'self'",
    `form-action 'self' https:${http}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}
