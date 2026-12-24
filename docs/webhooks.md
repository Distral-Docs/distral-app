# Slack and webhooks

Distral can tell other tools when something happens: a page is created or edited, someone comments,
or someone proposes a change. Admins set this up under **MCP & API Keys → Slack and webhooks**
(inside **Advanced** in Simple mode).

There are two kinds:

- **Slack channel:** paste the link from Slack's Incoming Webhooks app
  (`https://hooks.slack.com/services/…`). Distral posts a short message, such as
  "Maya Chen edited Deploy runbook", with a link back to the page.
- **Webhook:** any HTTPS endpoint. Distral posts the event as JSON and signs it, so your endpoint
  can check that it came from this server.

For each one you pick the events and the workspaces (every workspace, or a list). Events carry
titles, paths and who acted, never page text.

## Events

The same catalog as extensions (`EXTENSION_EVENT_TYPES` in `@distral/shared`):

| Event | When |
| --- | --- |
| `page.created`, `page.updated`, `page.moved`, `page.deleted`, `page.restored`, `page.verified`, `page.linked` | a change to a page is saved to Git, by a person, an agent or an import |
| `comment.created` | someone starts a thread or replies |
| `comment.resolved` | someone resolves a thread or merges its suggestion |
| `proposal.created` | someone proposes a change for review |
| `proposal.resolved` | a proposed change is approved or rejected |

## What a webhook receives

```http
POST /your/endpoint
content-type: application/json
distral-signature: t=1766534400,v1=5f0c…
distral-request-id: whd_…
distral-api-version: distral.extension/v1
distral-event-type: page.updated
distral-event-id: evt_…

{
  "api_version": "distral.extension/v1",
  "id": "evt_aud_…",
  "type": "page.updated",
  "occurred_at": "2026-12-24T09:30:00.000Z",
  "workspace": "eng",
  "actor": { "subject": "maya", "client": "distral-web-ui", "type": "human" },
  "data": {
    "page_id": "pg_…",
    "page_path": "wiki/eng/deploy-runbook.md",
    "title": "Deploy runbook",
    "commit_sha": "…",
    "summary": "Added the rollback step"
  }
}
```

The body is the extension event envelope (`ExtensionEventSchema`), and the signature is the one
Distral uses for calls to extension runtimes, so one check works for both.

### Checking the signature

`distral-signature` is `t=<unix seconds>,v1=<hex>`, where `v1` is HMAC-SHA256 of `<t>.<raw body>`
with the webhook's signing secret (shown once when you add the webhook, or when you make a new one).
Reject a timestamp more than five minutes off, and compare in constant time:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function fromDistral(secret, rawBody, header) {
  const parts = Object.fromEntries(header.split(',').map((kv) => kv.split('=', 2)));
  const t = Number(parts.t);
  if (!parts.v1 || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex'));
  const got = Buffer.from(parts.v1);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
```

Deliveries can repeat (a retry after a timeout, or **Retry** in the delivery list), so skip event
ids you have already handled.

## Delivery

- Any 2xx answer counts as delivered. Redirects are not followed.
- Timeouts (10 seconds), network errors, 408, 429 and 5xx are retried after 1 minute, 5 minutes,
  30 minutes, 2 hours, 6 hours and 15 hours, then given up. Other 4xx answers are not retried.
- After 50 failed deliveries in a row a webhook is switched off. Switching it back on starts the
  count again.
- **Deliveries** shows the last attempts with their HTTP status; **Retry** sends one again.
  **Send test** sends a sample event that changes nothing.
- The queue lives in `state.db` (`webhooks`, `webhook_deliveries`), so a restart loses nothing.
  Finished deliveries are kept 30 days, at most 200 per webhook.

## Safety

- URLs and signing secrets are stored encrypted (AES-256-GCM, with a key derived from
  `JWT_SECRET`). The admin screen shows only the host and the end of the path. If `JWT_SECRET`
  changes, enter the URLs again.
- Webhooks can't reach this server's own network: `https://` only, port 443, and the host must
  resolve to public addresses (private, loopback, link-local and cloud metadata addresses are
  refused). Distral connects to the address it checked, so a name can't switch to a private
  address between the check and the request.
- To send to a receiver on your own network, set `WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true`. That also
  allows `http://` and other ports. Leave it off on shared or hosted servers.
- Only admins can see or change webhooks.
- `WEBHOOKS_PAUSED=true` sends nothing, for a restored copy or a staging server that shouldn't post to the live server's channels. To keep a copy from emailing people too, also set `EMAIL_TRANSPORT=none`.

## Webhooks and extensions

Both use the same events and the same signature. The difference is who sets them up and what they
can do:

| | Webhook or Slack channel | Extension |
| --- | --- | --- |
| Set up by | an admin pasting a URL | an admin installing a `distral-extension.json` |
| Receives | the events picked | the events in its manifest, if granted `events:metadata` |
| Page text | never | with `events:content`, if granted |
| Can act in Distral | no | with the permissions it is granted (tools, proposals, imports) |

Use a webhook or Slack channel to tell another tool what happened. Use an extension when that
tool also needs to read pages or do something back in Distral. See [extensions](extensions/README.md).
