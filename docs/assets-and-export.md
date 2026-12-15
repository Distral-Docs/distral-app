# Images and export

## Uploading images

The web editor uploads pasted or dropped images to `POST /api/assets/upload`.
Distral accepts PNG, JPEG, WebP and GIF files up to 3 MB, checked by their
first bytes rather than their file name.

An upload is **not committed to Git**. Git history is permanent, so committing
on upload would keep every picture from a cancelled edit, or one replaced before
saving, in the repository forever. Instead:

1. The upload is written to a staging folder beside the repository
   (`$DATA_DIR/asset-staging/assets/<workspace>/<name>-<8 hex>.<ext>`).
   The response has `staged: true` and the image's final URL,
   `/api/assets/<workspace>/<file>`.
2. `GET /api/assets/...` serves the image from Git, or from staging while the
   page is still being edited, with the same workspace access check.
3. When a page is created or updated (web editor, MCP `create_page` /
   `update_page`, or an approved proposal), Distral looks for staged images the
   page's Markdown uses and commits them **in the same commit as the page**.
   They are then removed from staging.
4. Staged images no page has used are deleted after **7 days**, when the server
   starts and on each upload.

A page can only pull in a staged image from a workspace its author can write to.
A proposal that uses a newly uploaded image needs to be approved within those
7 days, or the image is gone.

There is no delete path for an image that is already committed. Removing it from
a page stops it being exported, but it stays in Git history like any other file.

## Exporting

| Export | Endpoint | Images |
| --- | --- | --- |
| One page as Markdown | `GET /api/export/page?path=wiki/...` | Links point at the server's full address (`BASE_URL/api/assets/...`), so they work outside the app for anyone signed in |
| All pages as one Markdown file | `GET /api/export/bundle?format=markdown[&workspace=...]` | Same as above |
| All pages as a ZIP | `GET /api/export/bundle?format=zip[&workspace=...]` | Every image a page uses is inside the ZIP under `assets/`, and page links are rewritten to relative paths (`../../assets/...`) |

Both relative (`/api/assets/...`) and absolute (`BASE_URL/api/assets/...`)
image links count as this server's images. An absolute link to **another**
server is left as it is and not bundled.

Limits:

- An export holds at most **256 MB** of pages and images before compression.
  Larger exports fail with `VALIDATION_ERROR`; export one space at a time.
- The ZIP writer uses the classic ZIP format, so it also refuses more than
  65,535 files or anything over 4 GB instead of writing a broken file.
- The export is built in memory on the server; compression runs off the main
  thread so other requests keep being served.
