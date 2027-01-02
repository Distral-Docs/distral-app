# Importing from other tools

Distral can read the export of another wiki or notes tool and turn it into
Distral pages, keeping the page tree, the links between pages and the images.

This page grows as each importer lands. Today:

| Source | What to give it | Status |
| --- | --- | --- |
| Markdown folder (Obsidian, Logseq, Foam, Bear, Outline, Joplin, a docs folder, a Distral export) | A ZIP or a folder | Available (command line, API, web app) |
| Notion (Markdown & CSV, or HTML) | The ZIP from **Settings → Export all workspace content**, or a page's **••• → Export** with subpages | Available (command line, API, web app) |
| Confluence (Cloud or Data Center space export, HTML) | The ZIP from **Space settings → Export space → HTML** | Available (command line, API, web app) |
| Confluence (Cloud or Data Center space export, XML) | The ZIP from **Space settings → Export space → XML** | Available (command line, API, web app) |
| Mintlify, GitBook, Docusaurus, MkDocs | The docs repository as a ZIP (GitHub: **Code → Download ZIP**) or a folder | Available (command line, API, web app) |
| Google Docs and Word | Google Takeout of Drive (Docs as `.docx`, the default), a folder of `.docx` files, or a Google Doc downloaded as **Web page (.html, zipped)** | Available (command line, API, web app) |
| Single Markdown or HTML files | Files picked on the **Import** screen | Available (web app) |

## From the command line

```bash
# Dry run on this computer: nothing is sent anywhere
npm run import -- ~/Downloads/vault.zip --workspace eng
npm run import -- ./my-vault --workspace eng --folder from-obsidian --out ./preview

# Dry run on your server, then the import
export DISTRAL_TOKEN=dst_pat_...   # a token with knowledge:write
npm run import -- ./my-vault --workspace eng --server https://docs.example.com
npm run import -- ./my-vault --workspace eng --server https://docs.example.com --run
```

Without `--run` nothing is changed: the command prints the pages it would
create, where each one would go, and everything that wouldn't come along as it
was. The dry run on the server also avoids names already taken there. With
`--run` the pages are created and progress is shown. If the run is interrupted,
run the same command again: pages already made are skipped.

| Option | Meaning |
| --- | --- |
| `--source <id>` | The tool the export came from. `auto` (the default) recognises it. |
| `--workspace <slug>` | Workspace the pages would go to. |
| `--folder <name>` | Put the whole import in one folder of the workspace. |
| `--json` | Print the plan as JSON: the report, every page's path and title, and the images. |
| `--out <dir>` | Also write the converted pages and their images to a folder, to read them before importing. |
| `--server <url>` | Distral server to import into. The token goes in `DISTRAL_TOKEN`. |
| `--run` | Create the pages on the server. |

## API

The command line uses these routes; the web app will too. All need a
signed-in person or a token with `knowledge:write` and write access to the
workspace. Only the person who started an import can see or use it.

| Route | Does |
| --- | --- |
| `GET /api/import/sources` | Importers available, the largest export taken, and the part size for uploads. |
| `POST /api/import/sessions` | Starts an import: `{ workspace, filename, size, source?, folder? }`. |
| `PUT /api/import/sessions/:id/upload?offset=N` | One part of the ZIP (raw bytes, at most 3 MB). A part at the wrong offset gets `409` with the bytes received, so a retry never adds a part twice. |
| `POST /api/import/sessions/:id/plan` | The dry run: the report and every page's path and title. Changes nothing. |
| `POST /api/import/sessions/:id/run` | Creates the pages in the background (`202`). |
| `GET /api/import/sessions/:id` | State (`uploading`, `uploaded`, `planned`, `running`, `done`, `failed`, `interrupted`), progress, pages created and problems. |
| `DELETE /api/import/sessions/:id` | Cancels the import and deletes the upload. |

Uploads wait in `$DATA_DIR/import-staging`, outside Git, and are deleted a day
after they were last used. `IMPORT_MAX_MB` sets the largest export a server
takes (default 512).


## From an AI assistant

Three MCP tools cover imports:

| Tool | Does |
| --- | --- |
| `list_import_sources` | The tools Distral imports from and how to start each import (read-only). |
| `import_documents` | Imports up to 200 Markdown or HTML documents (3 MB together) handed over as text. Paths become the page tree and links between the documents become Distral links, as with an export. `dry_run` is on unless the call sets it to `false`, so an assistant shows the report first. Needs an `authorization_basis` like every other write. |
| `get_import_status` | State, progress and report of an export import started in the web app or from the command line, by its `imp_…` id (read-only). |

Whole exports from Notion, Confluence or Google Drive are too large for one
tool call; an assistant points the person to the Import page or the command
line for those.

## What is kept

- **Page tree.** Folders become the page hierarchy. A folder's own page is its
  folder note: `Folder.md` next to the folder, or `Folder/Folder.md`,
  `Folder/index.md` or `Folder/README.md` inside it. Folders without a note
  stay folders.
- **Links.** `[[wikilinks]]` (with labels, `#headings` and `^blocks`),
  `![[embeds]]` and relative Markdown links become Distral links to the new
  paths. Links are matched the way Obsidian does: by path first, then by file
  name anywhere in the export. Links inside code are left as they are.
- **Images.** PNG, JPEG, WebP and GIF images a page uses are uploaded with the
  page, up to the usual 3 MB per image.
- **Frontmatter.** `title`, `tags`, `aliases`, created and updated dates and
  `author` are kept. Other simple fields become page properties. A Distral
  export keeps its page types and dates.
- **Where it came from.** Each page records the file it came from, and the
  original created and updated dates and author as the properties
  `source_created`, `source_updated` and `source_author`. The page's own
  dates are the day of the import, so freshness checks start from there.
- **Ontology.** If the wiki's ontology rejects a page's imported properties,
  the page is still created and the properties are added to it as a table.

## Notion

Export from Notion with **Export all workspace content** (Settings) or a
page's **••• → Export**, choosing **Markdown & CSV** (or HTML) and
**Include subpages**. Give the import the ZIP as it is; large exports that
Notion splits into `Part-1.zip`, `Part-2.zip` inside one ZIP are opened too.

- **Subpages** stay under their parent page.
- **Links** between pages, whether relative paths or `notion.so` links to a page
  in the export, become Distral links. `notion.so` links to pages that weren't
  exported stay web links.
- **Databases** become a page holding a table of the database's rows, with
  each row a page under it. Notion's `_all.csv` (every row) is used when it's
  there. A row's columns become the page's properties; `Tags` become tags,
  `Created time` and `Last edited time` the original dates, and
  `Last edited by` / `Created by` the original author. Relations show the
  related pages' names.
- **Callouts** become callouts (💡 a tip, ⚠️ a warning, anything else a note); images in the page are uploaded.
- Notion's comments, page history, synced blocks and database views other than
  the table aren't in the export, so they can't come along.

## Confluence

Export a space with **Space settings → Export space → HTML** (Cloud) or
**Space tools → Content tools → Export → HTML** (Data Center), and give the
import the ZIP.

- **Page tree.** The space's page list in `index.html` gives every page its
  parent and its order; a page missing from it is placed by its breadcrumbs.
- **Links** between pages, by file name or by Confluence URL (`/pages/<id>`,
  `viewpage.action?pageId=<id>`), become Distral links when the page is in the
  export.
- **Images and attachments.** Images in the page and image attachments are
  uploaded; the page keeps an **Attachments** list for files the body doesn't
  show. Other attachments are reported, with a note in the page.
- **Who and when.** The last editor becomes the original author, the "last
  modified on" date the original updated date, and the creator
  `source_created_by`. Labels become tags; the page id is kept as
  `confluence_page_id`.
- Info, note, tip and warning panels become quotes; code blocks keep their
  language.
- Comments, page history and restrictions aren't in Confluence's HTML export,
  so they can't come along. The XML export has the comments and every kind of
  attachment.

### The XML export

**Space settings → Export space → XML** holds more than the HTML one. On top of
the above, the import brings:

- **Attached documents**: PDF, Word, Excel, PowerPoint, text, Markdown, CSV,
  JSON, YAML, XML and ZIP files up to 25 MB, in their newest version. Readers
  get them as a download. Other kinds are reported, with a note in the page.
- **Comments**, as a list at the end of the page with who wrote them and when.
- `confluence_space` and `confluence_version`, next to `confluence_page_id`.

Only the current version of a published page is imported. Drafts, deleted pages
and blog posts are left out and counted in the report. A Jira macro becomes the
issue's key. Cloud exports carry account ids in place of names; those aren't
written into pages.

## Notion and Confluence with an API token

Instead of exporting by hand, the command line can fetch the pages through
Notion's or Confluence's API with your own token. The fetch runs on your
computer and the token never goes to the Distral server; the pages then go
through the same dry run and import as an export.

```sh
# Notion: create an internal integration (notion.so/profile/integrations),
# then share the pages with it (••• → Connections → your integration).
NOTION_TOKEN=ntn_... npm run import -- --from notion --workspace eng

# Confluence Cloud: an API token from id.atlassian.com → Security → API tokens.
CONFLUENCE_EMAIL=you@example.com CONFLUENCE_TOKEN=... \
  npm run import -- --from confluence --site https://team.atlassian.net --space ENG --workspace eng
```

Add `--server <url> --run` (with `DISTRAL_TOKEN`) to import, or `--out <dir>` to
read the converted pages first, as with an export.

- **Notion** brings every page and database shared with the integration, with
  subpages under their parent (pages inside columns and toggles too). Databases
  become a page with a table of their rows; a row's properties stay properties
  and `Tags` become tags. Images Notion stores are downloaded; images from other
  sites stay links. Give the integration "Read user information" to keep authors.
  Files other than images, comments and page history stay in Notion.
- **Confluence** brings one space from Confluence Cloud (`*.atlassian.net`):
  the page tree and its order, links between pages, image attachments, labels as
  tags, authors and dates. Code, info, note, warning, tip and expand macros come
  along; macros with nothing to show (table of contents, child pages) are left
  out and others are reported. Other attachments are listed on the page.
- Both are free in every edition. Keeping a workspace in sync on a schedule is
  the paid `external_sync` feature.

## Docs sites: Mintlify, GitBook, Docusaurus, MkDocs

Give the import the repository the site is built from. The site is recognised
by its config file, and read like a Markdown folder with these additions:

| Site | Pages | Order and tree | Components |
| --- | --- | --- | --- |
| Mintlify | `.mdx`/`.md` beside `docs.json` (or `mint.json`); `snippets/` and repository files like `README.md` are left out | The `navigation` in `docs.json` | `<Note>`, `<Warning>`, `<Tip>`, `<Info>`, `<Check>` become quotes; `<Steps>`/`<Step>` headings; `<Tabs>`/`<Tab>`, `<Accordion>`, `<ParamField>` bold titles; `<Card>` a link line; `<CardGroup>`, `<Frame>`, `<CodeGroup>` are unwrapped |
| GitBook | The folder `.gitbook.yaml` points to (or the one with `SUMMARY.md`) | `SUMMARY.md`, which also sets each page's parent and title | `{% hint %}` becomes a quote, `{% tabs %}` bold titles, `{% embed %}` and `{% file %}` links, `<figure>` an image with its caption |
| Docusaurus | `docs/` (images in `static/` are found from `/img/...` links); the blog isn't imported | `sidebar_position` | `:::note`/`:::tip[Title]` admonitions become quotes, `<Tabs>`/`<TabItem>` bold titles |
| MkDocs | `docs_dir` from `mkdocs.yml` (default `docs/`) | `nav` in `mkdocs.yml`, which also gives titles | `!!! note "Title"` and `??? tip` become quotes, `=== "Tab"` bold titles |

Links from the site root (`/quickstart`, `/img/logo.png`) and links to `.md`
or `.mdx` pages work either way. MDX `import`/`export` lines are dropped.
Components with no Distral equivalent keep their text and are reported once
per page. The site's own settings (logo, colours, redirects, versions,
OpenAPI files) aren't imported.

## Google Docs and Word

- **Google Drive**: use [Google Takeout](https://takeout.google.com), choose
  Drive, and keep Docs' format as Microsoft Word (the default). Give the import
  the Takeout ZIP; Drive's folders become the page tree. Shortcuts (`.gdoc`)
  hold no content and are reported.
- **One Google Doc**: **File → Download → Web page (.html, zipped)**. Bold,
  italics and code, which Google writes as generated styles, are kept, and
  Google's redirect links (`google.com/url?q=…`) are replaced by the real link.
- **Word files** (`.docx`): headings by style, numbered and bulleted lists
  (nested), bold, italics, strikethrough, monospace text as code, links,
  tables, line breaks and images. The document's title, author, last editor
  and created and modified dates are kept.
- Comments and footnotes aren't imported, and tracked changes come in as if
  accepted; each is reported. `.doc`, `.odt`, `.rtf` and `.pages` files are
  reported: save them as `.docx` first.

## What is reported instead

Nothing is dropped silently. The report lists, file by file:

- links to pages that weren't in the export (kept as plain text),
- attachments that aren't images (except from a Confluence XML export), and
  images in other formats or over 3 MB
  (a visible note marks each place in the page),
- embedded notes, which become links because Distral doesn't show one page
  inside another,
- frontmatter fields holding nested data,
- files no page uses, and files left out of the ZIP (unsafe names, symlinks,
  encrypted entries).

An import never overwrites a page: when a path is taken, the page gets the next
free name (`home-2.md`).

## Limits

An export can hold up to 50,000 files and 2 GB after unpacking, with at most
512 MB per file. ZIPs inside the ZIP (as Notion makes for large exports) are
opened one level deep within the same limits. File names that could point
outside the import, symlinks and encrypted entries are left out and reported.
