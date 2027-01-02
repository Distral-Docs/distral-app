# Example extensions

Each folder is a complete extension built with `@distral/extension-sdk`, kept
working by `sdk/extension-sdk/test/examples.test.ts`.

| Folder | Shows | Permissions |
| --- | --- | --- |
| [starter](starter) | An MCP tool that calls Distral back, and an event handler. Copy it to start your own. | `pages:read`, `events:metadata` |
| [opml-import](opml-import) | An importer that turns OPML outlines into a page tree with `key` and `parent_key`. | `import:files` |
| [bar-chart](bar-chart) | An editable editor block drawn in a sandboxed frame. | none |
| [linear-sync](linear-sync), [jira-sync](jira-sync) | Issues from a page's tasks, pages shown on the issues they name, and an issue card. | `pages:read`, `events:metadata`, `events:content` |

The manifest format, permissions and request shapes are in
[docs/extensions](../../../docs/extensions/README.md).
