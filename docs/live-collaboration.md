# Live collaboration

Distral shows who else has a page open and tells everyone on it the moment it is saved, by a
person in the web app or by an AI agent over MCP. This is the first part of real-time
co-editing; shared live editing builds on the same connection.

## What people see

- **Reading a page:** the faces of the others on it. Someone editing has a green dot. When the
  page is saved, a note at the bottom offers **Show latest**. New comments and replies appear by
  themselves.
- **Editing a page:** the same faces, and a notice as soon as someone else saves, with
  **Compare versions**. That opens the usual compare panel right away, instead of at your next
  save, so nobody overwrites anybody by accident.

On Distral Cloud, viewers (read-only users) show up as viewing, never editing. A person's email or sign-in name
never goes to other browsers: only their display name and a hashed key that keeps their colour the
same everywhere.

## How it works

`GET /api/live/pages/<page id>/stream` is a [Server-Sent Events](https://html.spec.whatwg.org/multipage/server-sent-events.html)
stream with four events: `hello` (this connection), `presence` (everyone on the page),
`page_changed` (a commit touched the page: who, through which client, and the new revision) and
`comments_changed` (a comment thread on the page changed; only its id is sent, and the browser
fetches the threads again).
`POST /api/live/pages/<page id>/presence` with `{ "conn_id", "state" }` is the heartbeat (every
20 seconds) and the viewing/editing switch. A connection that stops beating is dropped after
45 seconds. Both need the same sign-in and rights as reading the page.

Every Git commit that touches pages is published inside the server on a page event bus
(`instance.pageEvents.subscribe(...)` in `apps/server`), so other features can react to
writes from the web, MCP, proposals and imports in one place.

## Live documents

The same stream, opened with `&doc=1`, also carries the page's live document, so everyone editing
a page edits one shared copy. It uses [Yjs](https://yjs.dev), an open-source (MIT) library for
merging edits made at the same moment; it runs inside Distral, with no outside service.

When the stream ends with an error, as while a Distral Cloud workspace wakes up, the page opens a new
one after 1 second, then less often, up to every 15 seconds; a hidden tab waits until someone looks
at it. The editor says **Reconnecting…**, keeps what is typed, and a save waits for the connection.
If the server comes back without the latest edits, the browser puts in what was typed since the
last save.

- The live document holds the page's Markdown body (without its `# Title` line, which the editor
  shows as the title field) and the title, type, status and tags.
- Edits go up as `POST /api/live/pages/<page id>/doc` with Yjs messages, batched every 150 ms,
  and come down the stream as `sync` events. Cursors and selections travel the same way as
  `awareness` events.
- Only people who may change the page's workspace can edit live; viewers can follow along.
  Agents keep writing through MCP, where `human:lock` sections are enforced.
- A live document that differs from Git is saved under `DATA_DIR/live/docs/` within a couple of
  seconds of each edit, so a restart never loses it. When nobody has unsaved live edits, a commit
  from anywhere else (an agent, an import, a classic save) flows into the open editors at once.
- Each live document has an `epoch`. If the server ever lost one, browsers start a fresh copy
  instead of merging two copies of the same text, and carry over anything they hadn't sent.

## Saving, drafts and agents' edits

Live editing works the way Confluence's collaborative editing does:

- **A shared draft.** Live edits are a draft that everyone editing the page shares. It's kept on
  the server (under `DATA_DIR/live/docs/`), so it survives everyone leaving and server restarts,
  but it isn't a version: it isn't in Git and the page's history doesn't show it. Leaving the
  editor (Cancel, closing the tab) keeps it and asks nothing. The draft holds the title, text,
  type, status and tags; the other details (properties, relations, tracked code, review interval
  and change note) are kept only on Save, so leaving with changes to those asks first. Readers see **Unsaved draft** in the
  page header, with who typed, and can open the editor to pick it up.
- **Save makes a version.** Save asks the server to commit the shared text as it stands at that
  moment (`POST /api/live/pages/<page id>/save`), everyone's typing included. Anything typed while
  it saves stays in the draft. The commit's summary credits the others who typed ("Edited live
  with Ada Lovelace") unless you write one.
- **Agents read versions.** MCP clients read Git, so they see live edits once someone saves.
- **Discard draft** throws the draft away for everyone and puts the editor back to the saved page
  (`POST /api/live/pages/<page id>/discard`), after a confirmation that names anyone else editing.
- **Commits from elsewhere** (an agent over MCP, an import, a save from outside the live editor)
  are merged into the draft section by section, the same way proposals are merged, and appear in
  everyone's editor. When they change the same lines as the draft, the draft is left as it is, the
  editors are told, and saving shows the usual compare panel so nobody overwrites anybody.

## Limits and monitoring

- **Limits.** A page takes up to 50 open connections (readers and editors) and a server up to
  5,000; past that, new visitors still get the page, without live updates, until someone leaves.
  A live page body can be up to 2 million characters. A live document leaves memory a minute after its last editor leaves.
- **Busy servers.** When the server or a proxy in front of it answers 429, 502 or 503, the browser
  keeps the edits it hasn't sent, waits (half a second, doubling up to 8 seconds) and sends them
  again. Nothing typed is dropped. Distral Cloud limits each workspace to 25 requests a second;
  with edits batched every 150 ms, several people typing at once stay well under it most of the
  time, and the retry covers bursts.
- **Metrics.** `/metrics` reports `distral_live_connections` (open live connections) and
  `distral_live_documents` (live documents in memory).
- **Formatted text.** In the visual editor, a paragraph's rich-text field reports its caret in
  Markdown terms, so other people's cursors land in the right place even inside bold or links.

## Reverse proxies

SSE is plain HTTP, so it works through Distral Cloud, tunnels and ordinary reverse proxies with
no WebSocket setup. Two things matter:

- **Don't buffer the stream.** Distral sends `X-Accel-Buffering: no`, which nginx honours. For
  other proxies, turn response buffering off for `/api/live/`.
- **Idle timeout over 25 seconds.** The stream sends a keepalive comment every 25 seconds.

Presence lives in the server's memory. Run one Distral process per wiki (as the Docker image and
Distral Cloud do); several replicas behind a load balancer would each see only their own visitors.
