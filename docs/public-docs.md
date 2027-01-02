# Public docs

Publish some pages of your wiki as documentation that anyone can read, with no account. It is off until you turn it on.

1. Set `DISTRAL_PUBLIC_DOCS=true` and restart.
2. As an owner or admin, open a page in the editor, and under **Seen by** choose **Anyone on the internet**. Save.
3. Open `/public`.

## Who can publish

Only an owner or admin can make a page public, change a public page, or bring one back from the trash. Anyone else, AI clients included, proposes the change, and it goes live when an owner or admin approves it. Anyone who can edit a page can take it offline.

Two things to know first:

- **The whole page is public**, comments in its Markdown included. Comments in the margin, history and the names of authors are not.
- **Git goes around this.** Someone who can push to the wiki's Git remote can publish by writing `visibility: public` in a page's frontmatter. Protect that branch if it matters.

Drafts and replaced or archived pages are never shown. An image is public while a public page shows it.

## What is served

| Address | What it is |
| --- | --- |
| `/public` | The docs, with a menu and search |
| `/public/<space>` | One space's public pages |
| `/llms.txt`, `/llms-full.txt` | The pages for AI tools, as a list or as one file |
| `/public/raw/<page>.md` | One page as Markdown |
| `/public/mcp` | The public pages over MCP, read-only, no sign-in |

`/public/<space>/llms.txt`, `/llms-full.txt` and `/mcp` hold one space.

## Menu

Pages are grouped by their **Section**. To set the title and the order, add `_schema/api-navigation.yaml`:

```yaml
title: Acme API
groups:
  - title: Getting started
    pages: [docs/eng/quickstart.md, docs/eng/auth.md]
```

Pages it doesn't name follow after.

## Developer docs and OpenAPI

Pages can live under `docs/<space>/` as well as `wiki/<space>/`. They follow the same rules, and the sidebar lists them under **Developer Docs**. Any page can be public or private, wherever it lives.

Keep an OpenAPI 3 file (`.yaml` or `.json`) under `docs/specs/` or `docs/<space>/`, added through Git. To show one of its operations, name the file and operation in the page's details, or anywhere in the text:

````markdown
```openapi
spec_source: docs/specs/orders.yaml
operation_id: createOrder
```
````

Use `method` and `path` in place of `operation_id` if the operation has none. Only the operations that public pages show are public, not the rest of the file. AsyncAPI 2 files work too, without the sample requests.

A space called `docs` from before (`wiki/docs/`) still works, but write its links in full, like `[[wiki/docs/setup]]`. `[[docs/setup]]` now means `docs/setup.md` when that page exists.
