# Page freshness

Distral tells readers how far to trust a page. Each active page is in one of these states:

| State | Meaning |
| --- | --- |
| `verified` | A person checked the page, and the check is still within its review interval. |
| `due_soon` | Verified, but the review interval ends within 7 days. |
| `stale` | Verified once and the interval has run out, or never verified and unchanged for longer than the interval (90 days by default). |
| `active` | Never verified, and changed recently. |
| `inactive` | Draft, superseded or archived. |

## Review interval

A verification lasts for the page's `review_interval_days`. Pages without one use
`default_review_interval_days` in `_schema/workspace-policy.yaml` (60 if unset).
Set it per page in the editor, or with `review_interval_days` on `create_page` /
`update_page` (`null` on update goes back to the workspace default).

The state is worked out in one place, `evaluatePageFreshness` in `@distral/shared`,
using the workspace default. `read_page`, `/api/page` and `list_freshness` all return
that result as `freshness`, so the page header, the Activity inbox and agents always agree.

## Verifying

Verifying writes `verified_at` and `verified_by` to the page's frontmatter in a commit
of its own, without changing the text. In the web app, use **Verify** on the page or
in the Activity inbox; both verify the revision you are looking at, and a newer edit
in the meantime returns `REVISION_CONFLICT` instead of being stamped unseen. Over
HTTP it is `POST /api/page/verify` with `page_path` and `expected_revision`.

Only a person can verify. The call needs a signed-in web session or a token issued
for a person (for example `npm run pat:create -w @distral/server -- --actor-type human`). Agent tokens, including
PATs and the OAuth tokens chatbots get over MCP, are refused with `POLICY_VIOLATION`,
so an agent can never mark its own work as checked. There is no MCP tool for it.

A verification vouches for the text someone read. When an update changes the page's
text or title, Distral removes `verified_at` and `verified_by`, and the page shows as
unverified until it is checked again. Changes to tags, properties, relations or links
keep the verification.

## For agents

`list_freshness` lists every page you can read with its state, review interval and
days remaining, and `read_page` includes the same `freshness` for one page. Use them
to find stale pages worth an update. Agents cannot verify pages; they can tell the
person which pages are due for a check.
