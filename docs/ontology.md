# Typed Ontology (`_schema/ontology.yaml`)

The ontology is the vocabulary every writer shares: you in the web reader, a chatbot such as Claude or ChatGPT, and coding agents such as Claude Code. It says:

- which **typed properties** a page of each type can carry (for example a decision's `decision_status` and `decided_on`);
- which **named relations** may connect pages, and between which page types (for example a spec `implements` a decision).

Every `create_page` and `update_page` is checked against it before anything is committed. A write that does not fit fails with `ONTOLOGY_VIOLATION` and a list of issues, each with the field and, where there is a short list, the allowed values. An agent can fix its call and retry without a person stepping in.

## What a typed page looks like

```markdown
---
id: dst_default_token-spec
title: Token spec
page_type: spec
# ...the usual frontmatter...
properties:
  spec_status: draft
  owner: Atreya
relations:
  - rel: implements
    to: wiki/default/auth-decision.md
---
```

`to` is a wiki path or a page id (`dst_...`). Pages with no properties or relations are written exactly as before.

Relations show up in `read_page`: as `outgoing_links` with `link_type: rel:implements` on the page that declares them, and as `backlinks` on the page they point to. The web reader shows properties in the side panel and labels related pages with the relation name.

## The file

New wikis start with a small ontology that requires nothing, so writing habits keep working. Tighten it as your team settles on conventions.

```yaml
version: 1
enforcement: reject        # or warn: commit anyway and return ontology_warnings
types:
  decision:
    description: A choice that was made, and why.
    properties:
      decision_status: { type: enum, values: [proposed, accepted, rejected, superseded] }
      decided_on: { type: date }
      owner: { type: string }
    required_properties: [decision_status]   # optional
    additional_properties: false            # optional: reject undeclared properties
    required_sections: [Context, Decision]  # optional: headings the body must contain
relations:
  implements:
    from: [spec, guide, runbook, architecture, note]
    to: [decision, spec, architecture]
  part_of:
    to: [architecture, spec, index]
    max: 1                                   # at most one per page
```

Property types: `string`, `number`, `boolean`, `date` (`2026-12-15` or an ISO timestamp), `enum` (with `values`), `string_list`, `page_ref` (must point at an existing page). `'*'` in `from` / `to` means any page type.

Wikis created before the ontology existed get the starter file on their next start. If the file is removed, properties and relations are still stored but not checked, and writes return a `NO_ONTOLOGY` warning.

## For agents

Call `get_schema` once before writing typed data. It returns the allowed page types, workspaces and tags, the ontology, and a one-line-per-entry `ontology_summary`. Issue codes:

| Code | Meaning |
| --- | --- |
| `UNKNOWN_PROPERTY` | The type has `additional_properties: false` and this property is not declared |
| `MISSING_PROPERTY` | A `required_properties` entry is absent |
| `WRONG_PROPERTY_TYPE` | Value has the wrong type, or an enum value is not in `allowed` |
| `UNKNOWN_RELATION` | No relation by that name; `allowed` lists the relations |
| `RELATION_NOT_ALLOWED_FROM_TYPE` | This page type may not start that relation |
| `RELATION_TARGET_MISSING` | Target is not an existing page the writer can read |
| `RELATION_TARGET_WRONG_TYPE` | Target page type is not in the relation's `to` list |
| `RELATION_TO_SELF` | A page cannot relate to itself |
| `TOO_MANY_RELATIONS` | More edges than the relation's `max` |
| `MISSING_SECTION` | Body lacks a `required_sections` heading |

A relation target in a workspace the writer cannot read counts as missing, so relations never reveal pages outside a token's workspaces.

## In the web app

The page editor reads the ontology and builds the form from it:

- The page type list comes from the wiki's allowed types. Picking a type shows a "<type> details" section with one field per declared property: a checkbox for `boolean`, a list for `enum`, a page picker for `page_ref`, a date field for `date`, a number field for `number`, and a comma list for `string_list`. Required fields are marked.
- Relations are rows of "relation, target page". The relation list only offers relations this page type may start, and the page picker greys out pages whose type the relation does not accept. The editor flags a link to the page itself and rows past a relation's `max` straight away.
- Required sections show as chips that tick off as the headings appear in the body, with a button that adds the missing headings.
- About half a second after you stop typing, the editor asks the server to check the whole draft (`POST /api/page/validate`) and shows each issue next to its field. The server is the only judge, so the form and agents can never disagree. Properties the type does not declare are listed with a remove button.

The **Knowledge Graph** (sidebar, or the graph button on any page) draws every page you can read and the links between them:

- Colour shows the page type. Typed relations are solid lines with arrows, wikilinks are dashed, `related` links dotted, and `supersedes` links amber.
- Filter by page type, by relation or link kind, and by workspace; hide pages with no links; or show only the pages one to three links from the selected page.
- Click a page to see its typed relations in both directions (using each relation's `inverse` name), double-click or press "Open page" to read it, drag to move it, scroll (or pinch on a trackpad) to zoom. On the focused canvas, arrow keys step through pages, Enter opens one, `+`/`-` zoom and `0` fits the graph.
- The header counts pages, links, typed links, unlinked pages and broken links. Broken links open into a list.
- The List view shows the same pages and links as a table.
- The Properties view lists pages with their typed properties. Filter by type, status, verification or a property, count by any of them, and download the result as CSV or Markdown.

Links to pages in workspaces you cannot read are left out of the graph entirely.

REST endpoints used by the web app (session or bearer token):

| Endpoint | Returns |
| --- | --- |
| `GET /api/schema` | Allowed page types, workspaces, tags and the parsed ontology |
| `POST /api/page/validate` | `{ has_ontology, enforcement, issues }` for a draft page (nothing is written) |
| `POST /api/ontology/query` | `{ total, items, groups }`: pages by type, status, tags and typed properties, or by following relations |
| `GET /api/graph` | `{ nodes, edges, unresolved }` for every page the caller can read |

`POST /api/page`, `PUT /api/page` and `POST /api/proposals` take `properties` and `relations`; a rejected write answers 422 with `code: ONTOLOGY_VIOLATION` and the issues.

## Queries

`query_ontology` (MCP) and `POST /api/ontology/query` take the same fields. Runbooks that cost more than 100, dearest first, counted by owner:

```json
{ "page_type": "runbook", "where": [{ "property": "cost", "op": "gt", "value": 100 }],
  "sort_by": "property:cost", "group_by": "property:owner" }
```

- `where` takes `eq`, `neq`, `in`, `contains`, `gt`, `gte`, `lt`, `lte` and `exists`; a page must meet every condition.
- `total` and `groups` count every match. `limit` (up to 200) and `offset` page through them.
- `"mode": "traverse"` with `from_page` follows relations up to five steps (`max_hops`), by `rel` and `direction`.

Pages the caller can't read are left out of the results, the counts and the paths between pages.

## Properties and relations from extensions

An [extension](extensions/README.md) can add properties, relations and page templates in the spaces it is switched on for. It can't change or remove anything in `_schema/ontology.yaml`, and nothing it adds is required. A wiki without that file gets warnings from an extension's types, never refusals.

## Not yet

- The ontology file itself is edited as YAML; the web app does not have an ontology editor yet.
- Superseding a page leaves relations that point at it as they are, because they say what was true when they were written. Follow `superseded_by` to the page that replaced it.
