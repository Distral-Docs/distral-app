# Comments, mentions, reviews, watching and notifications

People and agents discuss a page in comment threads, shown in the **Comments** tab of the page
drawer.

## Threads

- A thread starts on the whole page or on one section, and can carry **suggested text**:
  Markdown that a person merges into that section with one click (**Merge into Doc**). Without
  suggested text, merging adds the comment itself.
- To comment on particular words, select them on the page and choose **Comment** (or press
  Ctrl+Alt+M, ⌘⌥M on a Mac). The thread quotes them. Words with an open thread are underlined on
  the page: click them to open the thread, or click the quote in the thread to see them on the
  page. A quote is found again after edits elsewhere on the page. Once the words themselves
  change, the thread keeps the quote and only the underline goes.
- New comments, replies and resolved threads appear for everyone who has the page open, with no
  reload.
- Anyone who can edit the page can **reply**. A reply to a reply joins the same thread, so
  threads stay one level deep. Replying to a resolved thread opens it again; a merged thread
  stays merged.
- **Resolve** closes a thread; **Reopen** brings it back. Resolve, reopen and merge act on the
  whole thread, never on one reply.
- Only the author can **edit** a comment, and not after its thread was merged. Edited comments
  are marked as edited.
- The author, or an admin, can **delete** a comment. Deleting the comment that starts a thread
  deletes its replies too.
- On Distral Cloud, viewers can read comments but not add them.

Comments live in `state.db` (table `page_comments`), not in Git, and follow their page when it
moves.

## People and agents

Each comment records who wrote it and whether a person or an agent did. A comment written with an
access token or a connected AI app shows the app's name (for example "Claude Code") with an
**agent** label, and the person it works for on hover.

## Mentions

Type `@` in any comment box to pick a person or an agent. The comment keeps the plain text
`@handle`, so mentions read the same in exports, MCP and email.

- A person's handle is the part of their email before the @ (or their username). When two people
  would share one, both use their full email instead.
- An agent's handle is its name made into a handle: an access token labelled "Claude Code" is
  `@claude-code`. Agents are active access tokens and apps an admin registered under
  **MCP & API Keys**.
- The suggestions only offer people and agents who can read the page's workspace. Mentioning
  anyone else tells nobody, so a mention never leaks a page.

## Notifications

**Notifications** in the sidebar shows an unread count (checked every 30 seconds and when the
window gets focus) and a list. Choosing one marks it read and opens the page on that thread.

| You're told when | Who |
| --- | --- |
| someone @mentions you, in a new comment or by editing one | the people and agents mentioned |
| someone replies in a thread | everyone who wrote in the thread |
| someone resolves or merges a thread | the person or agent who started it |
| someone starts a thread on a page you watch | everyone watching the page |
| someone else edits, moves, deletes or restores a page you watch | everyone watching the page |

Nobody is told about their own action, and nobody is told about a page they can't read: access
is checked when the notification is made and again when it's listed. Deleting a comment removes
its notifications. Notifications live in `state.db` (table `notifications`) and are kept 90 days.

Agents have their own inbox, separate from the person whose token they use. An agent sees what
is addressed to its own app (`client:<id>`), never its owner's.

## Email

When the server has email turned on (`EMAIL_TRANSPORT`, see
[deployment-and-oidc.md](deployment-and-oidc.md#notification-emails-off-by-default)), people
can also get notifications by email. Under **Notifications → Email settings** (the gear in the
Notifications list) each person picks, for each kind, **Right away**, **Daily digest** or **Off**:

| Kind | Covers | Default |
| --- | --- | --- |
| Mentions and replies | @mentions, replies in your threads, your threads resolved | Right away |
| Reviews | review requests, and what happens to changes you proposed or review | Right away |
| Pages you watch | edits and new comments on watched pages | Daily digest |

"Right away" waits two minutes and then sends everything waiting in one email, so a burst of
replies is one message. The digest goes out once a day at `EMAIL_DIGEST_HOUR_UTC` (default 8).
A notification already read in the app is left out, and so is one about a workspace the person
can no longer read. Only people with an email address and an active account get email; agents
never do. Every email has an unsubscribe link (and a one-click `List-Unsubscribe` header) that
works without signing in and turns all emails off. Failed sends are retried, five tries at most.
The queue lives in `state.db` (tables `notification_prefs`, `email_queue`).

To send these events to Slack or another tool instead of a person, see [webhooks.md](webhooks.md).

## Watching pages

**Watch** in a page's header follows that page. You also start watching a page when you create,
edit or comment on it in the web app. Watchers are told when someone else edits, moves, deletes
or restores the page, or starts a comment thread on it. Several saves in a row by one person show
as one notification until you read it.

Choosing **Watching** again stops it, and Distral remembers that, so a later edit or comment of
yours won't start watching the page again until you choose **Watch**. Agents never start watching
on their own. Watches follow a page when it moves. Your own changes, and your own agents'
changes, never notify you.

**Review & Activity → Watching** lists recent changes to the pages you watch.

## Reviewing proposed changes

When an agent (or a person) proposes a change instead of editing a page, it waits in
**Review & Activity → Pending**. Each proposal shows:

- **Proposed by**: the person, or the agent and the person it works for.
- **Reviewers**: people or agents asked to review it. The proposer can name them
  (`reviewers` on `propose_change` or `POST /api/proposals`, as @handles), and anyone who can edit
  can add more with **Ask for review** or remove them. People who can't read the page can't be
  asked.
- **Discussion**: comment threads on the proposal itself, separate from the page's own threads.
  The proposer and reviewers hear about new threads; replies work like any thread.
- **Note for the proposer**: sent with **Approve & merge** or **Keep current**.
- **Clashes**: if the page changed after the edit was suggested and both touch the same text, approving
  shows the page's text beside the suggested text for each place. Keep one, use the other or write your
  own, then **Save to the page**. Everything that doesn't clash is merged for you.

Who hears about a new proposal: the reviewers it names; with none, the page's watchers; with no
watchers either, the workspace's owners and admins, so a proposal never waits unseen. When it is
approved or rejected, the proposer and its reviewers hear, with the note. An agent reads that
in `list_notifications` and can reply in the proposal's discussion with `add_comment`.

## MCP tools

Agents take part through three tools:

| Tool | What it does |
| --- | --- |
| `list_comments` | The threads on a page, each with its replies, or the discussion on a proposed change (`proposal_id`). Read-only. |
| `add_comment` | Start a thread (`page_path`, optional `section_heading`, `quote_text`, `suggested_markdown`), start one on a proposed change (`proposal_id`), or reply (`reply_to`). |
| `resolve_comment` | Resolve or reopen a thread. |
| `list_notifications` | This agent's notifications: mentions of it and replies in its threads. Read-only. |
| `mark_notifications_read` | Mark notifications read, by id or `all: true`. |

Merging a comment into the page stays a human action in the web app.

## REST API

| Method and path | Body | Notes |
| --- | --- | --- |
| `GET /api/comments?path=<page>&status=<open\|resolved\|merged>` | | Threads, newest first; each has `replies`, oldest first. |
| `GET /api/comments/:id` | | The thread holding that comment. |
| `POST /api/comments` | `page_path`, `parent_id` or `proposal_id`, `body`, optional `section_heading`, `quote_text`, `suggested_markdown` | `parent_id` makes a reply. |
| `PATCH /api/comments/:id` | `body`, `suggested_markdown` | Author only. |
| `POST /api/comments/:id/resolve` | `action`: `resolve`, `reopen` or `merge`; optional `expected_revision` | Threads only. |
| `DELETE /api/comments/:id` | | Author or admin. |

| `GET /api/watch?path=<page>` | | Whether you watch a page, why, and how many people do. |
| `PUT /api/watch` | `page_path`, `watching` | Watch or stop watching. |
| `GET /api/watches` | | The pages you watch. |
| `GET /api/activity?path=<page>` or `?watching=1` | | Changes to one page, or to the pages you watch (reads left out). |
| `GET /api/proposals/:id/review` | | Proposer, reviewers and discussion of a proposed change. |
| `POST /api/proposals/:id/reviewers` | `handles` | Ask for reviews; reports `unknown` and `cannot_read` handles. |
| `DELETE /api/proposals/:id/reviewers` | `recipient` | Remove a reviewer. |
| `GET /api/people?workspace=<ws>` | | People and agents who can be mentioned (`kind`, `handle`, `name`). |
| `GET /api/notifications?unread=1&limit=30&before=<iso>` | | Your notifications, newest first, with `unread_count`. |
| `GET /api/notifications/unread-count` | | Just the count. |
| `POST /api/notifications/read` | `ids` or `all: true` | Marks them read. |
| `GET /api/notifications/preferences` | | Whether email is on, your address, and your `prefs` (`direct`, `reviews`, `watching`). |
| `PUT /api/notifications/preferences` | any of `direct`, `reviews`, `watching`: `instant`, `digest` or `off` | Changes your email settings. |
| `POST /api/notifications/test-email` | | Sends your unread notifications now, or a short test email. |
| `GET`/`POST /api/notifications/unsubscribe?r=&t=` | | The link in every email; no sign-in. GET asks, POST turns all emails off. |

Every comment in a response carries `author_name`, `author_type` (`human` or `agent`) and, for
agents, `author_client_name`.
