# Page rules

Page rules hide pages from some people or agents, or keep them from changing
them, inside a space they can otherwise open. They need an Enterprise license
(`advanced_permissions`). Community has none: everyone who can sign in reads and
edits every page.

Rules live in one file in the wiki's Git repository, `.distral/policies.yaml`.
Distral reads it again as soon as it changes. Nothing in the web app, the API or
MCP writes to it, so changing who sees what is a Git commit like any other.

```yaml
version: 1
rules:
  # Editors and viewers can't open anything under wiki/eng/pay.
  - id: pay-is-for-admins
    effect: deny
    match:
      roles: [viewer, editor]
      path_prefixes: [wiki/eng/pay]

  # Agents can read the handbook and suggest changes, but not edit it.
  - id: handbook-by-people
    effect: deny
    access: write
    match:
      actor_types: [agent]
      workspaces: [handbook]

  # Agents don't see drafts.
  - id: no-drafts-for-agents
    effect: deny
    match:
      actor_types: [agent]
      statuses: [draft]
```

## How a rule is read

- Every field in `match` has to fit. A rule with no `match` fits everyone and every page.
- **Who:** `roles` (`owner`, `admin`, `editor`, `viewer`), `subjects` (sign-in
  names), `actor_types` (`human`, `agent`), `client_prefixes` (the start of an
  app's client id). A rule about a person also covers their agents and tokens. A
  token that belongs to no user has no role.
- **Which pages:** `path_prefixes` (a folder, or one page), `workspaces`,
  `statuses`, `tags`, and `properties` (`{ audience: [board] }`).
- `access: read`, the default, decides who can open a page. Nobody can change a
  page they can't open. `access: write` decides only who can change it.
- `deny` always wins. `allow` rules matter with `default_effect: deny`, which
  closes every page no `allow` rule names; there, `access: write` lets someone
  read and change it.
- Whoever can edit a page can change its status, tags and properties, as long as
  they could still change it afterwards. Use `path_prefixes` for pages that must
  stay hidden.

## What a hidden page disappears from

Search, spelling suggestions, lists, the graph, backlinks, history and old
versions, activity, the trash, exports, its images, comments, proposals, share
links, live editing, notifications and their emails, page suggestions, property
queries, [snapshots](snapshots.md), and every MCP tool. Its history is hidden even from when it was at another address. A
share link made before the rule keeps working unless the rule fits everyone, so
revoke it.

Two kinds of content belong to a space and not to a page: raw captures, and
[facts](reconciliation.md). Somebody a rule hides any part of a space from
can't open either there. Importing into that space is closed to them too.

A [public page](public-docs.md) is taken off the internet as soon as a rule hides
it from anybody. Downloading a whole snapshot needs an admin no rule hides
anything from.

Rules don't cover [webhooks](webhooks.md) and [extension](extensions/README.md)
events, which an admin turns on per space, or anyone who can read the Git
repository itself.

## When the file is wrong

A misspelled field or broken YAML closes **every** page to everyone, and the
error and the server log say what to fix. Skipping a rule without a word could
show somebody a page it was there to hide.

If the license runs out, the wiki stays open, but pages a rule closes to anybody
are closed to everybody until you renew it or remove the file.
