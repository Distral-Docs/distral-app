# Extensions

Extensions add to Distral without changing its code: page templates, ontology
types and relations, MCP prompts and tools for assistants, importers for other
file formats, notifications and sync targets, and custom editor blocks.

> **Status:** this page describes the extension API, `distral.extension/v1`.
> The contract (manifest, permissions, events and runtime calls) is in place,
> and admins can install, enable and grant extensions. MCP tools, prompts and
> page events, importers and editor blocks are live. Templates and ontology
> additions are accepted in manifests and switched on in a later milestone.

## How extensions run

Extensions never run inside the Distral server. That keeps a self-hosted server
and every Distral Cloud workspace safe from code nobody reviewed.

- **Declarative contributions** are plain data in the manifest. Distral checks
  them and applies them: page templates, ontology additions and MCP prompts.
  An extension made only of these needs no server of its own.
- **Code contributions** live in the extension's own web service, its
  *runtime*. Distral calls it over HTTPS with signed requests: MCP tools,
  importers and event handlers. Editor blocks are web pages from the runtime,
  shown in a sandboxed iframe with no access to Distral's cookies or pages.

An admin enables an extension for chosen workspaces and grants it permissions.
An extension only ever gets what was granted, and anything that needs a
permission it wasn't granted stays off.

## Installing and enabling

Admins and owners manage extensions under **Extensions** in the account menu (your name, at the bottom of the sidebar).

- **Add one** from its address (Distral fetches the manifest, for example
  `https://ext.example.com/distral-extension.json`, which the SDK serves), by
  picking it under **Browse**, by pasting its `distral-extension.json`, or by putting the file
  in the server's extensions folder as `<name>/distral-extension.json` or
  `<name>.distral-extension.json`. The folder is `$DATA_DIR/extensions` unless
  `EXTENSIONS_DIR` says otherwise; it is read at startup and when you press
  **Read the folder again**. Files that don't validate are listed with the
  reason and not loaded.
- **Turn it on** for every workspace or a list of them, and tick the
  permissions to grant. Direct page writes (`pages:write`) start unticked.
  Anything that needs a permission you didn't grant stays off.
- **Signing secret:** an extension with its own service gets one when it is
  first turned on. It is shown once; give it to the extension so it can check
  that calls come from Distral. **New signing secret** replaces it at once.
  Distral keeps it encrypted.
- **Updates** keep the grant, minus permissions the new version no longer asks
  for. New permissions wait for an admin. If the service moves to another host,
  the extension is switched off until an admin turns it on again.

### Extension directories

**Browse** lists extensions from directories: JSON files that anyone can
publish, such as a company's own approved list. A server reads the ones in
`EXTENSIONS_DIRECTORY_URLS` (comma-separated). It defaults to the official
directory at [github.com/Distral-Docs/extensions](https://github.com/Distral-Docs/extensions),
where anyone can propose an extension; set it to `none` to list none,
or to your own list. The directory is only fetched when an admin opens
Extensions. Adding one
fetches its `manifest_url` and adds it switched off, exactly like pasting the
manifest; what it asks for is checked again from the manifest itself.

```json
{ "api_version": "distral.extension-directory/v1", "name": "Acme approved extensions",
  "extensions": [
    { "id": "acme.opml-import", "name": "OPML import", "version": "1.2.0",
      "description": "Imports outlines exported as OPML.",
      "publisher": { "name": "Acme" },
      "manifest_url": "https://opml.acme.example/distral-extension.json",
      "homepage": "https://acme.example/opml",
      "permissions": ["import:files"], "kinds": ["importers"] }
  ] }
```

[`examples/directory.json`](examples/directory.json) is a minimal single-entry
format example; the full list of SDK examples lives in
[github.com/Distral-Docs/extensions](https://github.com/Distral-Docs/extensions). Directories and manifests are fetched
with the same network rules as calls to extensions: https (or http on
localhost), no redirects, no cloud metadata addresses, and no private addresses
when `EXTENSIONS_BLOCK_PRIVATE_NETWORK` is set.

Every change is in the audit log (`extension:install`, `extension:enable`,
`extension:disable`, `extension:rotate-secret`, `extension:update`,
`extension:remove`). The same actions are in the API under
`/api/admin/extensions`, and `POST /api/extensions/validate` checks a manifest
for any signed-in user without installing it.

## The manifest

Every extension has a `distral-extension.json`. A full example is
[examples/slack-decisions.distral-extension.json](examples/slack-decisions.distral-extension.json).
The JSON Schema is
[distral-extension.schema.json](distral-extension.schema.json); point `$schema`
at it and most editors check the file as you type.

```json
{
  "$schema": "https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json",
  "api_version": "distral.extension/v1",
  "id": "acme.slack-decisions",
  "name": "Slack decisions",
  "version": "1.0.0",
  "description": "Posts to Slack when a decision page changes.",
  "publisher": { "name": "Acme" },
  "engines": { "distral": ">=0.17.0" },
  "permissions": ["events:metadata"],
  "runtime": { "type": "http", "base_url": "https://distral-ext.acme.example" },
  "contributes": {
    "event_handlers": [
      {
        "name": "post_to_slack",
        "title": "Post decisions to Slack",
        "purpose": "notify",
        "events": ["page.created", "page.updated"],
        "endpoint": "/events"
      }
    ]
  }
}
```

| Field | Meaning |
| --- | --- |
| `api_version` | Always `distral.extension/v1` for now. A breaking change gets a new version, and servers keep accepting old ones. |
| `id` | `publisher.name`, lower case, digits and dashes, such as `acme.slack-decisions`. `distral.` is reserved for official extensions. |
| `version` | Semantic version, such as `1.2.0` or `1.2.0-beta.1`. |
| `engines.distral` | Distral versions it works with: `*`, `0.17.x`, `^0.17.0`, `~0.17.1`, `>=0.17.0`, or comparators joined by spaces such as `>=0.17.0 <0.19.0`. |
| `permissions` | What it needs; see below. The manifest is rejected if a contribution needs a permission it doesn't ask for. |
| `runtime` | `{ "type": "http", "base_url": "https://..." }`. Required when there are tools, importers, event handlers or blocks. HTTPS only, except `http://localhost` and `http://127.0.0.1` while developing. No credentials, query or fragment. |
| `contributes` | What it adds; see below. Unknown keys are rejected, so a typo doesn't quietly do nothing. |

Validate a manifest in TypeScript with `parseExtensionManifest()` from
`@distral/shared`. It returns every problem with a path, such as
`contributes.mcp_tools[0].name`, or the parsed manifest with defaults filled in.

## Permissions

| Permission | What it allows |
| --- | --- |
| `pages:read` | Read pages and their history in the workspaces it is enabled for. |
| `pages:propose` | Suggest page changes, which wait for a person to approve them. |
| `pages:write` | Create and change pages directly. Every change is still a Git commit and an audit record, attributed to the extension. |
| `events:metadata` | Be told when pages, proposals and comments change: titles, paths and who changed them. Needed by event handlers. |
| `events:content` | Receive the Markdown of changed pages with each event. Needed by handlers with `include_content`. |
| `import:files` | Receive files that people choose to import with it. Needed by importers. |

Prefer `pages:propose` to `pages:write`: people stay in charge of what becomes
canonical, which is the point of Distral.

## Contributions

### Templates (declarative)

```json
{ "name": "incident_review", "title": "Incident review", "page_type": "runbook",
  "markdown": "# {{title}}\n\nOn {{date}}.\n\n## Timeline\n\n## Follow-ups\n" }
```

`{{title}}` and `{{date}}` are filled in when a page is created from it.

### Ontology (declarative)

Adds page properties and relations to the workspace's
[ontology](../ontology.md), in the same shape as `_schema/ontology.yaml`.
Additive only: an extension can add a property to a type or a new relation, but
never change or remove one the workspace or another extension defined.

```json
{ "types": { "runbook": { "properties": { "severity": { "type": "enum", "values": ["sev1", "sev2", "sev3"] } } } },
  "relations": { "caused_by": { "from": ["runbook"], "to": ["*"] } } }
```

### Prompts (declarative)

MCP prompts that assistants can offer. `{{argument}}` is replaced with the
argument's value.

### MCP tools

Listed by Distral's MCP server as `<extension id with _>__<tool>`, so
`acme.jira-sync` and tool `create_issue` become `acme_jira_sync__create_issue`.
The full name must fit in 64 characters. `input_schema` is JSON Schema with an
object at the top. `annotations` (`read_only`, `destructive`, `idempotent`,
`open_world`) become MCP tool hints; a tool is treated as writing unless it
says `read_only`.

Who sees them: a caller sees an extension's tools and prompts when the
extension is on for a workspace the caller can read, or for every workspace.
Tools that aren't `read_only` also need the caller's write scope. Distral checks
the arguments against `input_schema` before calling, so a bad call never
reaches your service.

Distral POSTs a `ToolCallRequest` to the tool's `endpoint` and expects a
`ToolCallResponse`:

```json
{ "api_version": "distral.extension/v1", "tool": "create_issue",
  "arguments": { "title": "..." },
  "context": { "request_id": "...", "workspace": "default",
               "actor": { "subject": "atreya", "client": "claude", "type": "agent" },
               "distral_url": "https://docs.example.com" } }
```

```json
{ "content": [{ "type": "text", "text": "Created ACME-42" }], "is_error": false }
```

`context.workspace` is the extension's workspace when it is on for exactly
one, and `*` when it covers several. Every call is in the audit log as
`mcp:<listed name>`. A failed call (an error status, a timeout, a redirect, an
answer in the wrong shape) reaches the assistant as a tool error with the
request id, never as a crash.

### Importers

Adds file types to **Import**, such as `.opml` or `.enex`. An importer shows up
under "From extensions" in the import screen's **Comes from** list, for the
workspaces the extension is allowed in, once an admin has granted
`import:files`.

People upload a ZIP as for any import. Every file in it with one of the
importer's `file_extensions` is sent to the importer, one POST per file, as an
`ImportRequest`:

```json
{ "api_version": "distral.extension/v1", "importer": "outline",
  "file": { "filename": "roadmap.opml", "path": "Plans/roadmap.opml",
            "content_base64": "...", "size": 1834 },
  "context": { "request_id": "req_...", "workspace": "eng",
               "actor": { "subject": "atreya", "client": "distral-web-ui", "type": "human" },
               "distral_url": "https://docs.example.com" } }
```

Answer with an `ImportResponse`: the Markdown documents the file holds.

```json
{ "documents": [
  { "filename": "roadmap.md", "title": "Roadmap", "key": "roadmap",
    "markdown": "Plans for the year. See [[distral-import:page:q1|Q1]].", "tags": ["plans"] },
  { "filename": "q1.md", "title": "Q1", "key": "q1", "parent_key": "roadmap",
    "markdown": "...", "warnings": ["Colours were dropped."] }
] }
```

- `key` names a document so others can sit under it (`parent_key`) or link to
  it with `[[distral-import:page:<key>]]` or `[[distral-import:page:<key>|label]]`.
  Links become ordinary page links once paths are known.
- `![alt](distral-import:file:<path>)` uses an image from the same ZIP, by its
  path inside the export (URI-encoded). The image is uploaded with the page.
- A document without `parent_key` goes in the folder its file was in, plus any
  `folders` you give.
- `warnings` say, in words for the person importing, what couldn't come along.

What happens next is the same as for the built-in importers: the person sees a
dry run with every page and any problems before anything is written, and the
pages are created as them, not as the extension. A file that fails (an error
answer, a timeout after 60 seconds, a file over `max_bytes`) is listed in the
report and the rest of the import goes on.

### Event handlers

Receive events, for notifications (`notify`), mirroring pages elsewhere
(`sync`) or other automation (`automation`). Events:

`page.created`, `page.updated`, `page.linked`, `page.moved`, `page.deleted`,
`page.restored`, `page.verified`, `proposal.created`, `proposal.resolved`,
`comment.created`, `comment.resolved`.

Each delivery is an `ExtensionEvent`:

```json
{ "api_version": "distral.extension/v1", "id": "evt_...", "type": "page.moved",
  "occurred_at": "2026-12-23T19:00:00Z", "workspace": "default",
  "actor": { "subject": "atreya", "client": "web", "type": "human" },
  "data": { "page_id": "...", "page_path": "wiki/new.md", "previous_path": "wiki/old.md",
            "title": "...", "commit_sha": "..." } }
```

Deliveries can repeat, so skip event ids you've already handled. `markdown` is
only included for handlers with `include_content` that were granted
`events:content`. `title` and `markdown` are read when the event is sent, so
after a retry they show the page as it is then.

Distral sends the `page.*` events today, from every committed write (the web
app, MCP clients, imports and other extensions alike). `proposal.*` and
`comment.*` are in the catalog and will be sent once those features record
their changes the same way.

How delivery works:

- Each matching handler gets its own delivery, kept in Distral's state
  database, so restarts don't lose events.
- Any 2xx answer counts as delivered. Anything else, a timeout or an unreachable
  service is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 6
  hours, then marked failed.
- An extension never hears about its own writes, so a sync can't loop on
  itself. Deliveries for an extension that was switched off, or lost the
  permission, are skipped.
- Admins see the recent deliveries of each extension under **Extensions**, with
  the error of any that didn't go through, and can send a failed one again.
- With a page permission granted, events also carry `distral_url` and a
  `distral_token` for calling Distral back, as tool calls do.

### Editor blocks

A block is stored in the page as a fenced code block whose info string is
`ext:<extension id>/<block name>`, so the page stays plain Markdown and reads
fine in Git, in exports and in any other editor:

````markdown
```ext:acme.charts/bar_chart
Q1: 12
Q2: 19
```
````

The web editor loads the block's `render_path` from the runtime in an iframe
with `sandbox="allow-scripts"` (no same-origin access, so no cookies and no
reach into the page around it) and talks to it by `postMessage`:

| From the editor | From the block |
| --- | --- |
| `distral:block:init` with `source`, `editable` and `theme` | `distral:block:ready` |
| `distral:block:theme` when light or dark mode changes | `distral:block:resize` with a `height` |
| | `distral:block:update` with a new `source` (editable blocks only) |

Any other message is ignored.

Where blocks show up, once an admin enables the extension:

- **Reading a page:** the fence is drawn as the block, in workspaces the
  extension is allowed in. Elsewhere, signed out (share links) or with the
  extension off, the fence is shown as ordinary code, so nothing is lost.
- **Editing:** the block's title is in the `/` menu. Inserting it adds the
  fence with the block's `initial_source`. The code field stays editable and
  the block is drawn under it. An editable block's `distral:block:update`
  changes the draft only; the person still saves the page.
- **Framing:** the app page's Content-Security-Policy `frame-src` lists the
  origins of enabled extensions with blocks, read on every page load, so
  enabling or removing one needs no restart and nothing else can be framed.

The block page is served by your service. Send your own CSP with it; the SDK's
`blockPage()` and `BLOCK_CSP` do that, and include the bridge script that wraps
these messages as `distral.onInit`, `distral.onTheme`, `distral.resize` and
`distral.update`.

## Requests from Distral

Every request to a runtime carries:

| Header | Value |
| --- | --- |
| `distral-signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, keyed with the secret Distral shows once when the extension is enabled |
| `distral-extension-id` | The extension's id |
| `distral-request-id` | Unique per request; quote it when reporting a problem |
| `distral-api-version` | `distral.extension/v1` |

Check the signature against the raw body before parsing it, compare in
constant time, and reject timestamps more than 300 seconds from now.
`verifyExtensionSignature(secret, rawBody, header)` in `@distral/core` does
exactly this, if your service is in TypeScript.

Distral's requests are kept narrow: they time out after 15 seconds, don't
follow redirects, and stop reading an answer past 1 MB. They never connect to
cloud metadata or other link-local addresses. Set
`EXTENSIONS_BLOCK_PRIVATE_NETWORK=true` to refuse loopback and private
addresses too, which shared hosting such as Distral Cloud should do. The check
is made on the address each connection actually uses, so a name that resolves
somewhere else later can't get around it.

## Building one with the SDK

[`@distral/extension-sdk`](../../sdk/extension-sdk/README.md) (in this
repository under `sdk/extension-sdk`, not yet on npm) types your manifest,
serves your tools, event handlers, importers and blocks with signature checks
built in, and gives you a client for calling Distral back. It runs on Node 18+,
Bun, Deno and edge runtimes.

Three complete examples live in
[`sdk/extension-sdk/examples`](../../sdk/extension-sdk/examples), and tests
keep them working:

- [starter](../../sdk/extension-sdk/examples/starter): an MCP tool that reads a
  page through the callback token, and an event handler. Copy it to start.
- [opml-import](../../sdk/extension-sdk/examples/opml-import): an importer that
  turns OPML outlines into a page tree.
- [bar-chart](../../sdk/extension-sdk/examples/bar-chart): an editable editor
  block.

## Calling Distral back

When an extension was granted `pages:read`, `pages:propose` or `pages:write`,
every call to it carries `context.distral_token`: a bearer token that works for
10 minutes (`context.distral_token_expires_at`) against Distral's MCP endpoint
(`<distral_url>/mcp`) and its `/api`. It acts as `extension:<id>`, in the
workspaces the extension is on for, with exactly what was granted:

| Granted | What the token can do |
| --- | --- |
| `pages:read` | Search, list and read pages and their history. |
| `pages:propose` | Suggest changes with `propose_change`. Direct writes fail with `PROPOSALS_ONLY`, and so does approving or rejecting a proposal. |
| `pages:write` | Create, change, move and link pages directly. Every write is a Git commit and an audit record by `extension:<id>`. |

Writes still need an `authorization_basis`, like any agent's. The token stops
working the moment the extension is switched off or removed. Don't store it: a
fresh one comes with every call.

## Versioning promise

Within `distral.extension/v1`, Distral only adds: new optional manifest fields,
new events, new optional request fields. Extensions should ignore fields they
don't know. Anything else waits for `v2`, and servers keep accepting `v1`
manifests alongside it.

## Built-in declarative packs & official integrations

- Declarative zero-permission packs (`docs/extensions/packs/`): `distral.adr-pack`, `distral.sre-pack`, and `distral.api-docs-pack` (templates + additive ontology extensions).
- Official issue-tracker extensions (`sdk/extension-sdk/examples/`): `distral.linear` and `distral.jira` (sandboxed issue card blocks, MCP action-item creation/linking tools, and lifecycle event sync).
