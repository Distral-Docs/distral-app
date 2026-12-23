# Importing from other tools

Distral can read the export of another wiki or notes tool and turn it into
Distral pages, keeping the page tree, the links between pages and the images.

This page grows as each importer lands. Today:

| Source | What to give it | Status |
| --- | --- | --- |
| Markdown folder (Obsidian, Logseq, Foam, Bear, Outline, Joplin, a docs folder, a Distral export) | A ZIP or a folder | Dry run |
| Single Markdown or HTML files | Files picked on the **Import** screen | Available (web app) |

## Dry run from the command line

```bash
npm run import -- ~/Downloads/vault.zip --workspace eng
npm run import -- ./my-vault --workspace eng --folder from-obsidian --out ./preview
```

Nothing is changed: the command prints the pages it would create, where each
one would go, and everything that wouldn't come along as it was.

| Option | Meaning |
| --- | --- |
| `--source <id>` | The tool the export came from. `auto` (the default) recognises it. |
| `--workspace <slug>` | Workspace the pages would go to. |
| `--folder <name>` | Put the whole import in one folder of the workspace. |
| `--json` | Print the plan as JSON: the report, every page's path and title, and the images. |
| `--out <dir>` | Also write the converted pages and their images to a folder, to read them before importing. |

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
- **Where it came from.** Each page records the file it came from.

## What is reported instead

Nothing is dropped silently. The report lists, file by file:

- links to pages that weren't in the export (kept as plain text),
- attachments that aren't images, and images in other formats or over 3 MB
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
