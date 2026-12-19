# Read-only share links

A share link lets someone outside the wiki read one page, without an account.

- **Make one:** open a page, press **Share**, pick an expiry (never, 7, 30 or 90 days) and press **Create link**. Editors, admins and owners with write access to the page's workspace can make links; viewers can see which links exist.
- **Copy it then:** the full address (`<BASE_URL>/s/<token>`) is shown once. Distral stores only a SHA-256 of the 256-bit token, so nobody, including the server's admins, can look it up later.
- **Turn it off:** press **Turn off** next to the link in the same dialog. It stops working at once.

## What a link shows

Only that page: its title, last update date and body, rendered the way the reader shows it. There is no sidebar, search or navigation, and `[[links]]` to other pages show as plain text. Images in the page load through the link (`/s/<token>/images/...`), and only images the page itself uses can be read that way.

A link follows its page when the page moves or is renamed within its workspace. It stops working when the page is deleted, moves to another workspace, the link expires, or someone turns it off. Every failure answers 404 the same way, so a guess learns nothing.

Every share response carries `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer` and `Cache-Control: no-store`.

## API

All of these need a signed-in session or a token with `knowledge:read` (list) or `knowledge:write` (make, turn off) for the page's workspace.

| Method | Path | Body | Answer |
| --- | --- | --- | --- |
| `GET` | `/api/shares?path=<page path>` | | `{ shares: [...] }`, newest first, without tokens |
| `POST` | `/api/shares` | `{ page_path, expires_in_days? }` (1–365) | `201 { share, token, url }` |
| `POST` | `/api/shares/<id>/revoke` | | `{ share }` |

The public side needs no sign-in: `GET /s/<token>` (the web app), `GET /s/<token>/content` (JSON) and `GET /s/<token>/images/<asset path>`.

## Distral Cloud

The Cloud router lets `GET` requests to `/w/<workspace>/s/<token>` (and its `/content` and `/images/...`) through to the workspace without a Cloud sign-in, plus the web app's own build files that the page needs. Everything else in the workspace still needs a Cloud session and membership.
