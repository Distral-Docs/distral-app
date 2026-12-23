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

## Reverse proxies

SSE is plain HTTP, so it works through Distral Cloud, tunnels and ordinary reverse proxies with
no WebSocket setup. Two things matter:

- **Don't buffer the stream.** Distral sends `X-Accel-Buffering: no`, which nginx honours. For
  other proxies, turn response buffering off for `/api/live/`.
- **Idle timeout over 25 seconds.** The stream sends a keepalive comment every 25 seconds.

Presence lives in the server's memory. Run one Distral process per wiki (as the Docker image and
Distral Cloud do); several replicas behind a load balancer would each see only their own visitors.
