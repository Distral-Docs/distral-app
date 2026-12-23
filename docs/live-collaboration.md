# Live collaboration

Distral shows who else has a page open and tells everyone on it the moment it is saved, by a
person in the web app or by an AI agent over MCP. This is the first part of real-time
co-editing; shared live editing builds on the same connection.

## What people see

- **Reading a page:** the faces of the others on it. Someone editing has a green dot. When the
  page is saved, a note at the bottom offers **Show latest**.
- **Editing a page:** the same faces, and a notice as soon as someone else saves, with
  **Compare versions**. That opens the usual compare panel right away, instead of at your next
  save, so nobody overwrites anybody by accident.

Viewers (read-only users) show up as viewing, never editing. A person's email or sign-in name
never goes to other browsers: only their display name and a hashed key that keeps their colour the
same everywhere.

## How it works

`GET /api/live/pages/<page id>/stream` is a [Server-Sent Events](https://html.spec.whatwg.org/multipage/server-sent-events.html)
stream with three events: `hello` (this connection), `presence` (everyone on the page) and
`page_changed` (a commit touched the page: who, through which client, and the new revision).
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

## Saving, and agents' edits

- **Save** in a live editor asks the server to commit the shared text as it stands at that
  moment (`POST /api/live/pages/<page id>/save`). Everyone's typing is in it, anything typed while
  it saves stays live on top, and the commit's summary credits the others who typed
  ("Edited live with Ada Lovelace") unless you write one.
- **Commits from elsewhere** (an agent over MCP, an import, a save from outside the live editor)
  are merged into unsaved live text section by section, the same way proposals are merged, and
  appear in everyone's editor. When they change the same lines, the live text is left as it is,
  the editors are told, and saving shows the usual compare panel so nobody overwrites anybody.
- **Cancel** when you're the only one editing puts the live text back to the saved page
  (`POST /api/live/pages/<page id>/discard`). With others still editing, leaving keeps the text
  with them and asks nothing.
- If everyone simply closes the tab, the unsaved live text is kept and comes back the next time
  someone opens the editor.

## Reverse proxies

SSE is plain HTTP, so it works through Distral Cloud, tunnels and ordinary reverse proxies with
no WebSocket setup. Two things matter:

- **Don't buffer the stream.** Distral sends `X-Accel-Buffering: no`, which nginx honours. For
  other proxies, turn response buffering off for `/api/live/`.
- **Idle timeout over 25 seconds.** The stream sends a keepalive comment every 25 seconds.

Presence lives in the server's memory. Run one Distral process per wiki (as the Docker image and
Distral Cloud do); several replicas behind a load balancer would each see only their own visitors.
