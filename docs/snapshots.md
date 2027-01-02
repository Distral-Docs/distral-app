# Snapshots

A snapshot is a fixed copy of the wiki at one moment, with a name: what it said at a release, or on the day of an audit. It is a Git tag (`distral-snapshot/<id>`) listed in `_schema/snapshots.json`, so it takes no extra space and never changes.

## Make one

Only an admin of the whole wiki can. Use an admin token:

```bash
curl -X POST https://docs.example.com/api/snapshots \
  -H "Authorization: Bearer dst_pat_..." -H "Content-Type: application/json" \
  -d '{"id": "release-2027-01", "label": "Release 2027.01"}'
```

It copies the wiki as it is now. Pass `commit_sha` to name an earlier commit instead.

## Read from one

`search_knowledge`, `read_page` and `list_pages` take `snapshot_id`, and so do `GET /api/search`, `/api/page` and `/api/tree`. `GET /api/snapshots` lists them.

People see what they may see today. A page in a workspace you can't read stays hidden in snapshots, also when it was moved there after the snapshot was made. Backlinks and history describe the current wiki, so a page read from a snapshot comes without them.

## A token for one snapshot

Give an auditor or an agent a token that reads one snapshot and nothing else: pass `pinned_snapshot_id` to `POST /api/admin/tokens`, or `--snapshot <id>` to `npm run pat:create`. It is always read-only. Over MCP it has three tools, `search_knowledge`, `read_page` and `list_pages`. Anything else answers `SNAPSHOT_PIN_REQUIRED`, and the token can't be used to sign in to the web app.

## Download one

`GET /api/snapshots/<id>/export` returns a `.tar.gz` of the repository at that commit, with a SHA-256 for each file in `snapshot-manifest.json`. The same snapshot always gives the same bytes.

The archive holds **everything**: every workspace, raw captures and settings. So it needs an admin of the whole wiki, and each download is in the audit log. On the server itself, `node apps/server/dist/cli-snapshot.js export --id <id> --out <file>` does the same.
