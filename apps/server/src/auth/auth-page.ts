/**
 * The look shared by Distral's server-rendered sign-in pages: the mcp.distral.app
 * connection picker, a Distral server's OAuth sign-in and consent pages, and the
 * Distral Cloud sign-in. One look across every step makes connecting an AI app
 * feel like one flow rather than four different sites.
 *
 * It matches the web app's sign-in screen (apps/web LoginScreen): Geist, the
 * ribbon mark with "Distral Docs", the red-to-violet glow rule, the dotted
 * backdrop, buttons with the logo's lit edge, and light and dark themes that follow the site preference or system.
 *
 * No scripts and no third-party assets. The pages load the mark and the font
 * from their own host: `${assetBase}/brand/mark-{light,dark}.png` and
 * `${assetBase}/fonts/geist.woff2`.
 *
 * This file is kept identical in apps/gateway/src/auth-page.ts and
 * apps/server/src/auth/auth-page.ts (a test checks), and copied into the
 * Distral Cloud control plane. Change all of them together.
 */

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Small inline icons (Lucide shapes), so the pages need no icon font or image requests. */
const svg = (path: string, cls = 'icon') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

export const ICONS = {
  arrowRight: svg('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>'),
  check: svg('<path d="M20 6 9 17l-5-5"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  moon: svg('<path d="M20.9 13.35A9 9 0 0 1 10.65 3.1a9 9 0 1 0 10.25 10.25Z"/>'),
  lock: svg('<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
  alert: svg('<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>'),
  server: svg('<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>'),
  chevronRight: svg('<path d="m9 18 6-6-6-6"/>'),
  link: svg('<path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><path d="M8 12h8"/>'),
  book: svg('<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>'),
  pencil: svg('<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>'),
  inbox: svg('<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>'),
} as const;

/** The page CSS. `assetBase` is the path the font is served under ('' or e.g. '/w/acme'). */
export function authPageStyle(assetBase: string): string {
  const dark = `
  color-scheme: dark;
  --bg: #100F13; --card: #1E1D23; --subtle: #232228; --ink: #EDEDEF; --body: #D2D2D6; --muted: #929299; --faint: #75757D;
  --line: rgba(255,255,255,.075); --line-strong: #75757D; --ribbon: #2A2930; --ribbon-top: #42414B; --lit-violet: #8C6BFF; --lit-red: #FF5A42; --accent: #A68DFF;
  --halo-red: rgba(255,90,66,.09); --halo-violet: rgba(140,107,255,.13); --dot: rgba(237,237,239,.17); --shadow: 0 0 0 1px var(--line), 0 28px 56px -16px rgba(0,0,0,.6);
  --red: #F87171; --red-bg: rgba(239,68,68,.14); --amber: #FBBF24; --amber-bg: rgba(245,158,11,.11);`;
  return `
@font-face { font-family: "Geist"; src: url("${assetBase}/fonts/geist.woff2") format("woff2"); font-weight: 100 900; font-style: normal; font-display: swap; }
:root { color-scheme: light;
  --bg: #F3F2F8; --card: #FFFFFF; --subtle: #F5F4F9; --ink: #1B1B1E; --body: #2E2E33; --muted: #67676F; --faint: #87878F;
  --line: #E8E6EE; --line-strong: #87878F; --ribbon: #1D1C22; --ribbon-top: #34333B; --lit-violet: #5B33D1; --lit-red: #F2452F; --accent: #5B33D1;
  --halo-red: rgba(242,69,47,.09); --halo-violet: rgba(91,51,209,.13); --dot: rgba(27,27,30,.17); --shadow: 0 0 0 1px var(--line), 0 2px 4px rgba(30,18,70,.04), 0 28px 56px -20px rgba(30,18,70,.2);
  --red: #B91C1C; --red-bg: rgba(239,68,68,.09); --amber: #8F5400; --amber-bg: rgba(245,158,11,.09); }
:root[data-theme="dark"] {${dark} }
@media (prefers-color-scheme: dark) { :root:not([data-theme]) {${dark} } }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; padding: 32px 16px;
  color: var(--body); font: 14px/1.5 "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased;
  position: relative; isolation: isolate;
  background: radial-gradient(64rem 40rem at 12% 0%, var(--halo-red), transparent 70%), radial-gradient(64rem 44rem at 90% 100%, var(--halo-violet), transparent 70%), var(--bg); }
body::before { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none;
  background: radial-gradient(var(--dot) 1px, transparent 1.4px) 50% 50% / 22px 22px; mask: radial-gradient(closest-side, #000 35%, transparent); }
.card { width: 100%; max-width: 420px; background: linear-gradient(90deg, var(--lit-red), var(--lit-violet)) 0 0 / 100% 3px no-repeat, var(--card); box-shadow: var(--shadow); border-radius: 16px; overflow-wrap: anywhere; transition: background-color .18s; }
.inner { padding: 38px 32px 34px; }
.brand { display: flex; align-items: center; justify-content: center; gap: 8px; margin-bottom: 20px; color: var(--ink); }
.brand img { display: block; width: 40px; height: 40px; }
.brand .word { font-size: 20px; line-height: 1; letter-spacing: -0.025em; white-space: nowrap; }
.brand .word b { font-weight: 600; }
.brand .word span { font-weight: 400; color: var(--muted); }
.head { text-align: center; margin-bottom: 24px; }
h1 { margin: 0; color: var(--ink); font-size: 18px; line-height: 1.35; font-weight: 600; letter-spacing: -0.015em; overflow-wrap: anywhere; }
.lead { margin: 6px 0 0; text-wrap: balance; color: var(--muted); font-size: 14px; }
p { margin: 0 0 14px; }
a { color: var(--accent); }
code, .mono { font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
.icon { width: 16px; height: 16px; flex: none; }
.stack { display: grid; gap: 10px; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
form { margin: 0; }
.btn { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 40px; margin: 0; padding: 9px 16px;
  border: 1px solid transparent; border-radius: 7px; color: #FFFFFF;
  background: linear-gradient(90deg, transparent, var(--lit-violet) 22%, var(--lit-red) 50%, var(--lit-violet) 78%, transparent) 50% 100% / 72% 2px no-repeat, linear-gradient(var(--ribbon-top), var(--ribbon) 62%);
  font: inherit; font-size: 14px; font-weight: 500; text-align: center; text-decoration: none; cursor: pointer; transition: background-size .22s, border-color .15s; }
.btn:hover { background-size: 125% 3px, auto; }
.btn.secondary { background: var(--card); color: var(--ink); border-color: var(--line-strong); }
.btn.secondary:hover { background: var(--subtle); }
a:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.divider { display: flex; align-items: center; gap: 12px; margin: 20px 0; color: var(--muted); font-size: 12px; }
.divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--line); }
label { display: block; margin: 0 0 6px; color: var(--ink); font-size: 13px; font-weight: 500; }
.field + .field { margin-top: 12px; }
input[type=text], input[type=email], input[type=password] { display: block; width: 100%; height: 40px; padding: 0 12px; border: 1px solid var(--line-strong); border-radius: 7px;
  background: var(--card); color: var(--ink); font: inherit; font-size: 14px; transition: border-color .15s, background-color .15s; }
input::placeholder { color: var(--muted); opacity: 1; }
.field input[aria-invalid="true"] { border-color: var(--red); }
.field-end { margin-top: 12px; }
.alert, .warn { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 7px; font-size: 13px; line-height: 1.45; margin: 0 0 16px; }
.alert { color: var(--red); background: var(--red-bg); }
.warn { margin-top: 16px; color: var(--amber); background: var(--amber-bg); }
.alert .icon, .warn .icon { margin-top: 1px; }
.alert.inline { margin: 12px 0 0; }
.note { display: flex; gap: 8px; align-items: flex-start; margin: 20px 0 0; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.note .icon { width: 14px; height: 14px; margin-top: 2px; color: var(--faint); }
.field .note { display: block; margin-top: 10px; }
.center { text-align: center; }
.note.centered { display: block; text-align: center; }
.link { display: flex; align-items: center; gap: 8px; margin: 0 0 20px; padding: 12px; border-radius: 10px; background: var(--subtle); }
.link .end { flex: 1 1 0; min-width: 0; display: flex; align-items: center; gap: 8px; }
.link .end:last-child { justify-content: flex-end; text-align: right; }
.link .avatar { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--card); border: 1px solid var(--line);
  color: var(--ink); font-weight: 600; font-size: 15px; }
.link .avatar img { width: 22px; height: 22px; }
.link .who { min-width: 0; }
.link .name { color: var(--ink); font-weight: 500; font-size: 13.5px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link .sub { color: var(--muted); font-size: 12px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link .bridge { flex: none; display: grid; place-items: center; width: 26px; height: 26px; color: var(--muted); }
.link .bridge .icon { width: 14px; height: 14px; }
.section { margin: 0 0 4px; color: var(--ink); font-size: 14px; font-weight: 600; }
.perms { list-style: none; margin: 0 0 18px; padding: 0; }
.perms li { display: flex; gap: 11px; padding: 11px 0; }
.perms li + li { border-top: 1px solid var(--line); }
.perms .icon { margin-top: 2px; color: var(--muted); }
.perms strong { display: block; color: var(--ink); font-weight: 500; font-size: 13.5px; }
.perms span { display: block; color: var(--muted); font-size: 12.5px; }
.meta { margin: 0 0 18px; color: var(--muted); font-size: 12.5px; }
.meta p { margin: 0; }
.meta p + p { margin-top: 4px; }
.meta strong { color: var(--ink); font-weight: 500; }
.host { margin: 0 0 16px; padding: 10px 12px; border: 1px solid var(--line-strong); border-radius: 7px; background: var(--subtle); color: var(--ink);
  font: 500 14px/1.4 "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; text-align: center; }
.choices { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.choice { display: flex; align-items: center; gap: 10px; width: 100%; margin: 0; padding: 12px 14px; border: 1px solid var(--line-strong); border-radius: 8px;
  background: var(--card); color: var(--ink); font: inherit; font-size: 14px; font-weight: 500; text-align: left; text-decoration: none; cursor: pointer; transition: background-color .15s, border-color .15s; }
.choice:hover { background: var(--subtle); border-color: var(--ink); }
.choice .grow { flex: 1; min-width: 0; }
.choice small { display: block; color: var(--muted); font-weight: 400; font-size: 12px; }
.choice .icon { color: var(--faint); }
.status { display: grid; place-items: center; margin: 0 0 14px; }
.status .icon { width: 22px; height: 22px; }
.status.bad { color: var(--red); }
.status.ok { color: var(--ink); }
.status.pending, .status.asleep { color: var(--muted); }
.status:is(.pending, .asleep) + .head .lead, .status:is(.pending, .asleep) ~ .note { min-height: 3em; }
.legal { color: var(--muted); font-size: 12px; text-align: center; }
.legal a { color: inherit; text-decoration: none; }
.legal a:hover { color: var(--ink); text-decoration: underline; }
.legal a + a { margin-left: 16px; }
@media (max-width: 460px) {
  .inner { padding: 26px 22px 24px; }
  input[type=text], input[type=email], input[type=password] { height: 44px; font-size: 16px; }
  .btn, .choice { min-height: 44px; }
}
@media (max-width: 360px) { .status:is(.pending, .asleep) + .head .lead { min-height: 4.5em; } }
@media (prefers-reduced-motion: reduce) { .card, .btn, .choice, input[type] { transition: none; } }
`;
}

/** Apply only the site's explicit preference, leaving the CSP-hashed CSS and system fallback intact. */
export function withAuthTheme(page: string, preference?: string): string {
  if (preference !== 'light' && preference !== 'dark') return page;
  return page
    .replace('<html lang="en">', `<html lang="en" data-theme="${preference}">`)
    .replace('<meta name="color-scheme" content="light dark">', `<meta name="color-scheme" content="${preference}">`)
    .replaceAll('media="(prefers-color-scheme: dark)"', `media="${preference === 'dark' ? 'all' : 'not all'}"`);
}

/** Default to the system theme. withAuthTheme also covers the mark inside a connection strip. */
export function brandMark(assetBase: string, size = 40): string {
  return `<picture><source srcset="${escapeHtml(assetBase)}/brand/mark-dark.png" media="(prefers-color-scheme: dark)"><img src="${escapeHtml(assetBase)}/brand/mark-light.png" width="${size}" height="${size}" alt=""></picture>`;
}

/** The two ends of a connection: an app on the left, Distral on the right. Values are plain text. */
export function linkStrip(opts: { appName: string; appSub?: string; distralName: string; distralSub?: string; assetBase: string }): string {
  const initial = escapeHtml((opts.appName.trim()[0] ?? '?').toUpperCase());
  return `<div class="link" aria-hidden="true">
  <div class="end"><div class="avatar">${initial}</div><div class="who"><div class="name">${escapeHtml(opts.appName)}</div>${opts.appSub ? `<div class="sub">${escapeHtml(opts.appSub)}</div>` : ''}</div></div>
  <div class="bridge">${ICONS.link}</div>
  <div class="end"><div class="who"><div class="name">${escapeHtml(opts.distralName)}</div>${opts.distralSub ? `<div class="sub">${escapeHtml(opts.distralSub)}</div>` : ''}</div><div class="avatar">${brandMark(opts.assetBase, 22)}</div></div>
</div>`;
}

export function renderAuthPage(opts: {
  /** Browser tab title; " · Distral" is added. */
  title: string;
  /** Path prefix the page's own assets are served under: '' or e.g. '/w/acme'. */
  assetBase: string;
  /** Trusted HTML for the card body, under the logo. Escape every value in it. */
  body: string;
  /** Override for the whole <style> element content, when a CSP hash needs a fixed style. */
  style?: string;
}): string {
  const base = escapeHtml(opts.assetBase);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(opts.title)} · Distral</title>
<link rel="icon" type="image/svg+xml" href="${base}/favicon.svg?v=2">
<link rel="icon" type="image/png" href="${base}/favicon.png?v=2">
<style>${opts.style ?? authPageStyle(opts.assetBase)}</style>
</head>
<body>
<main class="card"><div class="inner">
<div class="brand">${brandMark(opts.assetBase)}<span class="word"><b>Distral</b> <span>Docs</span></span></div>
${opts.body}
</div></main>
<footer class="legal"><a href="https://distral.app">distral.app</a><a href="https://distral.app/privacy/">Privacy</a><a href="https://distral.app/terms/">Terms</a></footer>
</body>
</html>`;
}

/** A simple page with a status icon, a title and a message, for errors and dead ends. Values are plain text. */
export function renderMessagePage(opts: {
  title: string;
  message: string;
  assetBase: string;
  tone?: 'bad' | 'ok' | 'pending' | 'asleep';
  hint?: string;
  action?: { href: string; label: string };
  style?: string;
}): string {
  const tone = opts.tone ?? 'bad';
  const icon = { bad: ICONS.alert, ok: ICONS.check, pending: ICONS.clock, asleep: ICONS.moon }[tone];
  return renderAuthPage({
    title: opts.title,
    assetBase: opts.assetBase,
    style: opts.style,
    body: `<div class="status ${tone}">${icon}</div>
<div class="head"><h1>${escapeHtml(opts.title)}</h1><p class="lead"><!--email_off-->${escapeHtml(opts.message)}<!--/email_off--></p></div>
${opts.action ? `<a class="btn" href="${escapeHtml(opts.action.href)}">${escapeHtml(opts.action.label)}</a>` : ''}
${opts.hint ? `<p class="note centered"><!--email_off-->${escapeHtml(opts.hint)}<!--/email_off--></p>` : ''}`,
  });
}
