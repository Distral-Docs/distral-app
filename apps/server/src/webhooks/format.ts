import { createHmac, timingSafeEqual } from 'node:crypto';
import { EXTENSION_HEADERS, type ExtensionEvent } from '@distral/shared';

/**
 * The two shapes Distral posts: the extension event envelope, signed the same way as calls to
 * extension runtimes (so one verifier works for both), and a Slack message.
 */

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, as in EXTENSION_HEADERS.signature. */
export function signBody(secret: string, body: string, now = new Date()): string {
  const t = Math.floor(now.getTime() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

/** Checks a signature header; what a receiver does. Exported for tests and the docs' example. */
export function verifySignature(secret: string, body: string, header: string, now = new Date(), toleranceSeconds = 300): boolean {
  const parts = Object.fromEntries(header.split(',').map((kv) => kv.split('=', 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1 || Math.abs(now.getTime() / 1000 - t) > toleranceSeconds) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'));
  const got = Buffer.from(parts.v1);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export function webhookHeaders(secret: string, event: ExtensionEvent, deliveryId: string, body: string, now = new Date()) {
  return {
    [EXTENSION_HEADERS.signature]: signBody(secret, body, now),
    [EXTENSION_HEADERS.requestId]: deliveryId,
    [EXTENSION_HEADERS.apiVersion]: event.api_version,
    'distral-event-type': event.type,
    'distral-event-id': event.id,
  };
}

const VERB: Record<ExtensionEvent['type'], string> = {
  'page.created': 'created',
  'page.updated': 'edited',
  'page.linked': 'linked',
  'page.moved': 'moved',
  'page.deleted': 'deleted',
  'page.restored': 'restored',
  'page.verified': 'verified',
  'proposal.created': 'proposed a change to',
  'proposal.resolved': 'resolved a proposed change to',
  'comment.created': 'commented on',
  'comment.resolved': 'resolved a comment on',
};

/** Slack's mrkdwn treats <, > and & specially. */
function slackEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function titleFromPath(path: string): string {
  const slug = path.split('/').pop()?.replace(/\.md$/, '') ?? path;
  return slug.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** A Slack incoming-webhook message for an event. */
export function slackMessage(event: ExtensionEvent, opts: { baseUrl: string; actorName: string }) {
  const d = event.data;
  const title = d.title || (d.page_path ? titleFromPath(d.page_path) : 'a page');
  const link =
    event.type.startsWith('proposal.')
      ? `${opts.baseUrl}/activity`
      : d.page_path && event.type !== 'page.deleted'
        ? `${opts.baseUrl}/?page=${encodeURIComponent(d.page_path)}`
        : null;
  const who = slackEscape(opts.actorName);
  const what = link ? `<${link}|${slackEscape(title)}>` : `*${slackEscape(title)}*`;
  const status = event.type === 'proposal.resolved' && d.proposal_status ? ` (${slackEscape(d.proposal_status)})` : '';
  const line = `${who} ${VERB[event.type]} ${what}${status}`;
  const detail = d.summary ? slackEscape(d.summary).slice(0, 280) : null;
  const plain = `${opts.actorName} ${VERB[event.type]} ${title}${status}${d.summary ? `: ${d.summary.slice(0, 280)}` : ''}`;
  return {
    text: plain,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: detail ? `${line}\n>${detail.replace(/\n/g, '\n>')}` : line } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `${slackEscape(event.workspace)} · Distral` }] },
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

/** Slack incoming-webhook URLs look like https://hooks.slack.com/services/T…/B…/… */
export function isSlackWebhookUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'hooks.slack.com' && /^\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+$/.test(u.pathname);
  } catch {
    return false;
  }
}
