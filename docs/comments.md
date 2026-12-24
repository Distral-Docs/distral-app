# Comments and threads

People and agents discuss a page in comment threads, shown in the **Comments** tab of the page
drawer.

## Threads

- A thread starts on the whole page or on one section, and can carry **suggested text**:
  Markdown that a person merges into that section with one click (**Merge into Doc**). Without
  suggested text, merging adds the comment itself.
- Anyone who can edit the page can **reply**. A reply to a reply joins the same thread, so
  threads stay one level deep. Replying to a resolved thread opens it again; a merged thread
  stays merged.
- **Resolve** closes a thread; **Reopen** brings it back. Resolve, reopen and merge act on the
  whole thread, never on one reply.
- Only the author can **edit** a comment, and not after its thread was merged. Edited comments
  are marked as edited.
- The author, or an admin, can **delete** a comment. Deleting the comment that starts a thread
  deletes its replies too.
- Viewers can read comments but not add them.

Comments live in `state.db` (table `page_comments`), not in Git, and follow their page when it
moves.

## People and agents

Each comment records who wrote it and whether a person or an agent did. A comment written with an
access token or a connected AI app shows the app's name (for example "Claude Code") with an
**agent** label, and the person it works for on hover.

## MCP tools

Agents take part through three tools:

| Tool | What it does |
| --- | --- |
| `list_comments` | The threads on a page, each with its replies. Read-only. |
| `add_comment` | Start a thread (`page_path`, optional `section_heading`, `quote_text`, `suggested_markdown`) or reply (`reply_to`). |
| `resolve_comment` | Resolve or reopen a thread. |

Merging a comment into the page stays a human action in the web app.

## REST API

| Method and path | Body | Notes |
| --- | --- | --- |
| `GET /api/comments?path=<page>&status=<open\|resolved\|merged>` | | Threads, newest first; each has `replies`, oldest first. |
| `GET /api/comments/:id` | | The thread holding that comment. |
| `POST /api/comments` | `page_path` or `parent_id`, `body`, optional `section_heading`, `quote_text`, `suggested_markdown` | `parent_id` makes a reply. |
| `PATCH /api/comments/:id` | `body`, `suggested_markdown` | Author only. |
| `POST /api/comments/:id/resolve` | `action`: `resolve`, `reopen` or `merge`; optional `expected_revision` | Threads only. |
| `DELETE /api/comments/:id` | | Author or admin. |

Every comment in a response carries `author_name`, `author_type` (`human` or `agent`) and, for
agents, `author_client_name`.
