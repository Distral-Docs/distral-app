# Moving, renaming and deleting pages

Pages can be moved, renamed, deleted and restored from the web app, the REST API and MCP. Each action is one Git commit.

## Move and rename

`move_page` (MCP), `POST /api/page/move` (REST), or **⋯ → Rename or move…** on a page. In the sidebar, drag a page onto a folder to move it there.

- Give `new_path`, `title`, or both, plus `expected_revision` (or `expected_content_hash`).
- The page keeps its id. Git records the file as a rename, so `git log --follow` keeps its history. The page's history in Distral goes back through moves and stays in the trash too.
- In the same commit, every other page that pointed at the old path is updated:
  - `[[wikilinks]]` in the body, keeping each link's style (with or without `wiki/` and `.md`) and any `#heading`. Links shown as code stay as written. A link label that repeated the old title follows a rename; other labels stay.
  - `related`, `supersedes`, `superseded_by` and typed `relations`. Relations that use the page id need no change.
- Comments and pending proposals on the page follow it to the new path. A proposal can still be approved after the move, or after other edits, as long as they didn't change the same text.
- The old path is free for a new page, which gets an id of its own.
- Moving into another workspace sets the page's `workspace` to match.

A move is refused when:

- the revision is stale (`REVISION_CONFLICT`);
- a page already exists at the new path;
- a page in a workspace the caller can't edit links to the page (the move would break its link);
- an agent would have to change a link inside a `<!-- human:lock -->` block.

## Delete and restore

`delete_page` / `POST /api/page/delete` / **⋯ → Delete…** moves the page to `trash/<trash id>/wiki/...` in the repository, with `deleted_at`, `deleted_by` and `deleted_from` in its frontmatter. It leaves search, the tree and the graph at once.

- Links to a deleted page are left as they are, so they work again after a restore. The response lists the pages that link to it (`linked_from`).
- Agents can't delete pages that have `<!-- human:lock -->` sections.
- `list_trash` / `GET /api/trash` / **Trash** in the account menu (your name, at the bottom of the sidebar) lists deleted pages the caller can read.
- `restore_page` / `POST /api/trash/restore` puts a page back at its old path. If a new page has taken that path, pass `restore_to`.

There is no "empty trash" yet: deleted pages stay in `trash/` until someone removes them with Git. Git keeps every version either way.

## Go back to an old version

**History** on a page lists its versions with the date and the person of each. Choose one, then
**Whole page** to read the page as it was or **What changed** for that version's edits. **Restore
this version** makes it the newest one. Nothing is lost: the text it replaces stays in the history,
so a restore can be undone the same way. Links in the old text follow pages that have moved since.
People who can edit the page can restore it.

## Scoped task policies

`move` and `delete` are new operations for `allowed_operations` in `_schema/workspace-policy.yaml`. The default `coding-agent-docs` policy does not include them, so agents working under it can't move or delete pages unless you add them. User-directed writes are not affected. A restore counts as `create`.
