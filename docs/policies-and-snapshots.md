# Declarative Read Policies & Pinned Git Snapshots

## Read Access Policies (`.distral/policies.yaml`)

Place `.distral/policies.yaml` (or `_schema/read-policies.yaml`) in the knowledge repository to enforce declarative read rules across REST, search, freshness, ontology queries, and MCP tools:

```yaml
version: 1
default_effect: allow
rules:
  - id: hide-drafts-from-agents
    description: Agents may not read draft pages
    effect: deny
    match:
      actor_types: [agent]
      statuses: [draft]
```

Denied reads on `read_page` fail with HTTP `403` (`POLICY_DENIED`, including `policy_id` and `violated_rule`) and write a `rejected` receipt to `audit_log` with `policy_id`. List/search/freshness/ontology query results silently omit denied rows.

## BYO OIDC Group Mapping

Configure group-to-role and group-to-workspace mapping on self-hosted OIDC deployments:

- `OIDC_GROUPS_CLAIM` (default: `groups`)
- `OIDC_GROUP_ROLE_MAP` (e.g. `'{"platform-admins":"admin","engineers":"editor"}'`)
- `OIDC_GROUP_WORKSPACE_MAP` (e.g. `'{"platform":["engineering:write","docs:read"]}'`)

When `OIDC_ROLE_CLAIM` is absent, the highest-ranked matching group role is assigned; matching workspace grants are merged (`write` upgrades `read`).

## Pinned Git Snapshots

Freeze any commit as an immutable annotated Git tag (`distral-snapshot/<id>`) recorded in `_schema/snapshots.json`:

```bash
npm run snapshot -- create --id release-2027-01 --label "Release 2027.01"
npm run snapshot -- list
npm run snapshot -- export --id release-2027-01 --out release.tar.gz
```

Exports produce deterministic POSIX USTAR `.tar.gz` archives (sorted paths, zeroed mtime/uid/gid) with a SHA-256 `snapshot-manifest.json`, so exporting the same commit twice yields identical bytes.

Create snapshot-pinned Personal Access Tokens (`pinned_snapshot_id`) to lock audit/compliance agents to one immutable point in time: reads automatically resolve against that commit, mismatched `snapshot_id` arguments or any write attempt fail with `SNAPSHOT_PIN_REQUIRED` (`403`).
