/**
 * The look shared by Distral's server-rendered sign-in pages: the mcp.distral.app
 * connection picker, a Distral server's OAuth sign-in and consent pages, and the
 * Distral Cloud sign-in. One look across every step makes connecting an AI app
 * feel like one flow rather than four different sites.
 *
 * It matches the web app's sign-in screen (apps/web LoginScreen): Geist, the
 * ribbon mark with "Distral Docs", the red-to-violet glow rule, the dotted
 * backdrop, and light and dark themes that follow the site preference or system.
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
  --bg: #0C0C10; --card: #141419; --subtle: #18181F; --ink: #F4F4F6; --body: #D5D5DC; --muted: #8A8C99; --faint: #6C6E7C;
  --line: rgba(255,255,255,.075); --line-strong: #6C6E7C; --accent: #A68DFF; --accent-hover: #B9A5FF; --accent-ink: #0C0C10; --accent-soft: rgba(166,141,255,.12);
  --red: #F87171; --red-bg: rgba(239,68,68,.12); --red-line: rgba(239,68,68,.3);
  --amber: #FBBF24; --amber-bg: rgba(245,158,11,.1); --amber-line: rgba(245,158,11,.3);
  --glow: linear-gradient(90deg, #F5544A 0%, #D9457F 48%, #8C6BFF 100%);
  --halo-red: rgba(245,84,74,.11); --halo-violet: rgba(140,107,255,.14); --dot: rgba(255,255,255,.06);
  --shadow: 0 24px 54px -12px rgba(0,0,0,.6), 0 0 0 1px rgba(255,255,255,.06); --shadow-xs: 0 1px 2px rgba(0,0,0,.3);`;
  return `
@font-face { font-family: "Geist"; src: url("${assetBase}/fonts/geist.woff2") format("woff2"); font-weight: 100 900; font-style: normal; font-display: swap; }
:root { color-scheme: light;
  --bg: #F7F7F9; --card: #FFFFFF; --subtle: #F1F1F5; --ink: #0F1014; --body: #25262D; --muted: #646776; --faint: #858897;
  --line: #E7E7EC; --line-strong: #858897; --accent: #5B33D1; --accent-hover: #4824B3; --accent-ink: #FFFFFF; --accent-soft: rgba(91,51,209,.08);
  --red: #B91C1C; --red-bg: rgba(239,68,68,.09); --red-line: rgba(239,68,68,.25);
  --amber: #9A5B00; --amber-bg: rgba(245,158,11,.09); --amber-line: rgba(180,83,9,.28);
  --glow: linear-gradient(90deg, #E8432F 0%, #C73A6E 48%, #6A3FE0 100%);
  --halo-red: rgba(214,49,42,.09); --halo-violet: rgba(106,63,224,.11); --dot: #D2D2DB;
  --shadow: 0 24px 54px -12px rgba(20,18,32,.22), 0 0 0 1px rgba(20,18,32,.06); --shadow-xs: 0 1px 2px rgba(20,18,32,.05); }
:root[data-theme="dark"] {${dark} }
@media (prefers-color-scheme: dark) { :root:not([data-theme]) {${dark} } }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; padding: 32px 16px;
  color: var(--body); font: 14px/1.5 "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased;
  background-color: var(--bg);
  background-image: radial-gradient(60rem 36rem at 18% 8%, var(--halo-red), transparent 62%), radial-gradient(56rem 40rem at 86% 96%, var(--halo-violet), transparent 62%), radial-gradient(var(--dot) 1px, transparent 1px);
  background-size: auto, auto, 24px 24px; background-attachment: fixed; }
.card { width: 100%; max-width: 420px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; overflow-wrap: anywhere; box-shadow: var(--shadow); transition: background-color .18s, border-color .18s; }
.card::before { content: ""; display: block; height: 3px; background: var(--glow); }
.inner { padding: 30px 30px 28px; }
.brand { display: flex; align-items: center; justify-content: center; gap: 9px; margin-bottom: 22px; color: var(--ink); }
.brand img { display: block; width: 36px; height: 36px; }
.brand .word { font-size: 19px; line-height: 1; letter-spacing: -0.025em; white-space: nowrap; }
.brand .word b { font-weight: 600; }
.brand .word span { font-weight: 400; color: var(--muted); }
.head { text-align: center; margin-bottom: 22px; }
h1 { margin: 0; color: var(--ink); font-size: 20px; line-height: 1.3; font-weight: 600; letter-spacing: -0.02em; overflow-wrap: anywhere; }
.lead { margin: 6px 0 0; color: var(--muted); font-size: 13.5px; }
p { margin: 0 0 14px; }
a { color: var(--accent); }
code, .mono { font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
.icon { width: 16px; height: 16px; flex: none; }
.stack { display: grid; gap: 10px; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
form { margin: 0; }
.btn { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 40px; margin: 0; padding: 9px 16px;
  border: 1px solid transparent; border-radius: 6px; background: var(--accent); color: var(--accent-ink); box-shadow: var(--shadow-xs);
  font: inherit; font-size: 14px; font-weight: 500; text-align: center; text-decoration: none; cursor: pointer; transition: background-color .15s, border-color .15s; }
.btn:hover { background: var(--accent-hover); }
.btn.secondary { background: var(--card); color: var(--ink); border-color: var(--line-strong); }
.btn.secondary:hover { background: var(--subtle); }
a:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.divider { display: flex; align-items: center; gap: 12px; margin: 20px 0; color: var(--muted); font-size: 12px; }
.divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--line); }
label { display: block; margin: 0 0 6px; color: var(--ink); font-size: 13px; font-weight: 500; }
.field + .field { margin-top: 12px; }
input[type=text], input[type=email], input[type=password] { display: block; width: 100%; height: 40px; padding: 0 12px; border: 1px solid var(--line-strong); border-radius: 6px;
  background: var(--card); color: var(--ink); font: inherit; font-size: 14px; transition: border-color .15s, background-color .15s; }
input::placeholder { color: var(--muted); opacity: 1; }
.field input[aria-invalid="true"] { border-color: var(--red); }
.field-end { margin-top: 12px; }
.alert, .warn { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 6px; font-size: 13px; line-height: 1.45; margin: 0 0 16px; }
.alert { color: var(--red); background: var(--red-bg); border: 1px solid var(--red-line); }
.warn { color: var(--amber); background: var(--amber-bg); border: 1px solid var(--amber-line); }
.alert .icon, .warn .icon { margin-top: 1px; }
.alert.inline { margin: 12px 0 0; }
.note { display: flex; gap: 8px; align-items: flex-start; margin: 20px 0 0; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.note .icon { width: 14px; height: 14px; margin-top: 2px; color: var(--faint); }
.field .note { display: block; margin-top: 10px; }
.center { text-align: center; }
.note.centered { display: block; text-align: center; }
.link { display: flex; align-items: center; gap: 8px; margin: 0 0 20px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--subtle); }
.link .end { flex: 1 1 0; min-width: 0; display: flex; align-items: center; gap: 8px; }
.link .end:last-child { justify-content: flex-end; text-align: right; }
.link .avatar { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--card); border: 1px solid var(--line);
  color: var(--ink); font-weight: 600; font-size: 15px; }
.link .avatar img { width: 22px; height: 22px; }
.link .who { min-width: 0; }
.link .name { color: var(--ink); font-weight: 500; font-size: 13.5px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link .sub { color: var(--muted); font-size: 12px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link .bridge { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 999px; color: var(--accent); background: var(--accent-soft); }
.link .bridge .icon { width: 14px; height: 14px; }
.section { margin: 0 0 8px; color: var(--muted); font-size: 12px; font-weight: 500; text-transform: uppercase; letter-spacing: .04em; }
.perms { list-style: none; margin: 0 0 18px; padding: 0; border: 1px solid var(--line); border-radius: 10px; }
.perms li { display: flex; gap: 11px; padding: 11px 14px; }
.perms li + li { border-top: 1px solid var(--line); }
.perms .icon { margin-top: 2px; color: var(--accent); }
.perms strong { display: block; color: var(--ink); font-weight: 500; font-size: 13.5px; }
.perms span { display: block; color: var(--muted); font-size: 12.5px; }
.meta { margin: 0 0 18px; color: var(--muted); font-size: 12.5px; }
.meta p { margin: 0; }
.meta p + p { margin-top: 4px; }
.meta strong { color: var(--ink); font-weight: 500; }
.host { margin: 0 0 16px; padding: 10px 12px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--subtle); color: var(--ink);
  font: 500 14px/1.4 "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; text-align: center; }
.choices { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.choice { display: flex; align-items: center; gap: 10px; width: 100%; margin: 0; padding: 12px 14px; border: 1px solid var(--line-strong); border-radius: 8px;
  background: var(--card); color: var(--ink); font: inherit; font-size: 14px; font-weight: 500; text-align: left; text-decoration: none; cursor: pointer; transition: background-color .15s, border-color .15s; }
.choice:hover { background: var(--subtle); border-color: var(--accent); }
.choice .grow { flex: 1; min-width: 0; }
.choice small { display: block; color: var(--muted); font-weight: 400; font-size: 12px; }
.choice .icon { color: var(--faint); }
.status { display: grid; place-items: center; width: 44px; height: 44px; margin: 0 auto 14px; border-radius: 999px; }
.status .icon { width: 22px; height: 22px; }
.status.bad { color: var(--red); background: var(--red-bg); }
.status.ok { color: var(--accent); background: var(--accent-soft); }
.status.pending, .status.asleep { color: var(--muted); background: var(--subtle); }
.status:is(.pending, .asleep) + .head .lead, .status:is(.pending, .asleep) ~ .note { min-height: 3em; }
.legal { color: var(--muted); font-size: 12px; text-align: center; }
.legal a { color: inherit; text-decoration: none; }
.legal a:hover { color: var(--ink); text-decoration: underline; }
.legal .sep { margin: 0 6px; color: var(--faint); }
@media (max-width: 460px) {
  .inner { padding: 26px 20px 22px; }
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
export function brandMark(assetBase: string, size = 36): string {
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
<footer class="legal"><a href="https://distral.app">distral.app</a><span class="sep">·</span><a href="https://distral.app/privacy/">Privacy</a><span class="sep">·</span><a href="https://distral.app/terms/">Terms</a></footer>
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
