/** The gateway's small HTML pages: choose Distral Cloud or your own server, confirm a server, and an error. No scripts, no external assets. */
import { escapeHtml as escape, ICONS, linkStrip, renderAuthPage, renderMessagePage } from './auth-page.js';

/** The gateway serves its pages and their assets from its own root. */
const ASSET_BASE = '';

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
  <button type="submit" class="btn">Continue with Distral Cloud ${ICONS.arrowRight}</button>
</form>
${opts.error ? `<p class="alert inline" role="alert">${ICONS.alert}<span>${escape(opts.error)}</span></p>` : ''}`
    : '';
  const own = opts.selfHosted
    ? `${opts.cloud ? '<div class="divider">or</div>' : ''}
<form method="post" action="/oauth/authorize/continue">
  <input type="hidden" name="request_id" value="${escape(opts.requestId)}">
  <label for="server">${opts.cloud ? 'Your own Distral server' : 'Your Distral server'}</label>
  <input id="server" name="server" type="text" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" required
    placeholder="docs.example.com" value="${escape(opts.server ?? '')}"${opts.serverError || !opts.cloud ? ' autofocus' : ''}${opts.serverError ? ' aria-invalid="true" aria-describedby="server-error"' : ''}>
  ${opts.serverError ? `<p class="alert inline" id="server-error" role="alert">${ICONS.alert}<span>${escape(opts.serverError)}</span></p>` : ''}
  <div class="field-end"><button type="submit" class="btn${opts.cloud ? ' secondary' : ''}">${ICONS.server} Continue with my server</button></div>
</form>`
    : '';
  const lead = opts.cloud
    ? 'Choose where your Distral lives. You’ll sign in on the next page.'
    : 'Enter your Distral server’s address. You’ll sign in on your server’s own page next.';
  return renderAuthPage({
    title: 'Connect to Distral',
    assetBase: ASSET_BASE,
    body: `<div class="head"><h1>Connect ${escape(opts.clientName)} to Distral</h1><p class="lead">${lead}</p></div>
${cloud}
${own}
<p class="note">${ICONS.lock}<span>Requests from ${escape(opts.clientName)} pass through Distral's connection service on their way to your Distral. Their content is never stored.</span></p>`,
  });
}

/** Asks the person to confirm the self-hosted server before they are sent to its sign-in page. */
export function confirmServerPage(opts: { requestId: string; clientName: string; server: string; host: string }): string {
  return renderAuthPage({
    title: 'Confirm your Distral server',
    assetBase: ASSET_BASE,
    body: `<div class="head"><h1>Connect to ${escape(opts.host)}?</h1><p class="lead">${escape(opts.clientName)} will read and write your knowledge on this Distral server.</p></div>
${linkStrip({ appName: opts.clientName, appSub: 'AI app', distralName: opts.host, distralSub: 'Your Distral server', assetBase: ASSET_BASE })}
<p class="warn">${ICONS.alert}<span>Only continue if this is your organization's server and you typed or chose this address yourself. If a link or a message sent you here, go back.</span></p>
<form method="post" action="/oauth/authorize/continue">
  <input type="hidden" name="request_id" value="${escape(opts.requestId)}">
  <input type="hidden" name="server" value="${escape(opts.server)}">
  <input type="hidden" name="confirmed" value="yes">
  <button type="submit" class="btn">Yes, sign in at ${escape(opts.host)} ${ICONS.arrowRight}</button>
</form>
<p class="note">${ICONS.lock}<span>You'll sign in on that server's own page. Requests then pass through Distral's connection service; their content is never stored.</span></p>`,
  });
}

export function errorPage(title: string, message: string): string {
  return renderMessagePage({ title, message, assetBase: ASSET_BASE });
}

/** CSP for the pages: inline style only, and a form that may continue to the person's Distral. */
export function pageCsp(baseUrl: string): string {
  const http = baseUrl.startsWith('http://') ? ' http:' : '';
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    `form-action 'self' https:${http}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}
