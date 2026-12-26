# Directory & Marketplace Submission Kit

Copy-paste-ready metadata for listing **Distral Docs** across MCP registries, plugin directories, and curated lists. All facts below match `v0.24.1` (33 built-in MCP tools + scoped toolset profiles + dynamic extensions). <!-- x-release-please-version -->

## Canonical Metadata

- **Name:** Distral Docs
- **Official MCP Registry ID:** `io.github.Distral-Docs/distral-docs` (live at `https://registry.modelcontextprotocol.io/v0/servers?search=distral`)
- **Remote MCP Endpoint (Distral Connect, OAuth 2.1):** `https://mcp.distral.app/mcp`
- **Live Read-Only Demo:** `https://demo.distral.app/` (MCP: `https://demo.distral.app/mcp`, no sign-in required)
- **Website:** `https://distral.app`
- **Source Repo:** `https://github.com/Distral-Docs/distral-app`
- **Plugins & Extensions Repo:** `https://github.com/Distral-Docs/distral-plugin`
- **License:** Apache-2.0 (Community edition)
- **Support / Security:** `support@distral.app` · `security@distral.app`
- **Privacy / Terms:** `https://distral.app/privacy` · `https://distral.app/terms`
- **Short Description:** Shared, Git-backed Markdown knowledge base and 33-tool Streamable HTTP MCP server for AI assistants and coding agents.
- **Long Description:**
  > Distral Docs is an open-source (Apache-2.0), self-hosted knowledge base that gives Claude, ChatGPT, Gemini, Cursor, Claude Code, Codex, VS Code, and other AI clients one shared, versioned memory stored as plain Markdown files in a Git repository you own. Connect over Streamable HTTP `/mcp` with OAuth 2.1 (DCR, CIMD, PKCE `S256`) or scoped Personal Access Tokens (`dst_pat_...`). Features 33 built-in MCP tools, batch `read_page`, scoped `?tools=` profiles (`coding`, `voice`, `reader`, `core`, `reconcile`, `review`, `collab`, `admin`, `import`, `extensions`), revision-checked writes, 3-way merge, proposal review, `<!-- distral:lock -->` protected sections, a model-agnostic Knowledge Reconciliation Engine, live Yjs collaboration, comments/@mentions, Slack/webhooks, universal importers, voice/mobile brainstorm capture, and `distral.extension/v1` extensions.
- **Categories:** Productivity, Knowledge Management, Developer Tools
- **Tags:** `mcp`, `knowledge-base`, `documentation`, `ai-memory`, `git`, `markdown`, `self-hosted`, `oauth`
- **Toolset Profile Examples (direct `/mcp` URLs):**
  - Coding agents: `https://<your-host>/mcp?tools=coding`
  - Voice / mobile: `https://<your-host>/mcp?tools=voice`
  - Read-only research: `https://<your-host>/mcp?tools=reader`
  - Composed: `https://<your-host>/mcp?tools=core,reconcile`

### Install Commands

- **Claude Code:** `claude plugin marketplace add Distral-Docs/distral-plugin` then `claude plugin install distral-docs@distral` (or in-session `/plugin install distral-docs --marketplace Distral-Docs/distral-plugin`)
- **Gemini CLI:** `gemini extensions install https://github.com/Distral-Docs/distral-plugin`
- **VS Code / GitHub Copilot:** `code --add-mcp '{"name":"distral","type":"http","url":"https://mcp.distral.app/mcp"}'`
- **Cursor deep link:** `cursor://anysphere.cursor-deeplink/mcp/install?name=distral&config=eyJ1cmwiOiJodHRwczovL21jcC5kaXN0cmFsLmFwcC9tY3AifQ==`
- **ChatGPT:** Settings → Apps / Plugins → Add custom MCP server → `https://mcp.distral.app/mcp` (OAuth 2.1)
- **Self-host (Docker):** `curl -fsSL https://distral.app/install | bash`

---

## 1. Claude Plugin Directory

- **Portal:** https://claude.ai/directory/manage
- **Repository:** `https://github.com/Distral-Docs/distral-plugin`
- **Marketplace manifest:** `.claude-plugin/marketplace.json` (plugin: `distral-docs`, source: `./plugins/distral-docs`)
- **Remote MCP URL:** `https://mcp.distral.app/mcp` (OAuth 2.1 + PKCE `S256`)
- **Category:** Productivity
- **Tags:** `mcp`, `knowledge-base`, `documentation`, `memory`
- **Reviewer notes:** Read-only demo is live at `https://demo.distral.app/mcp` (no auth required). Full self-hosted/Connect OAuth flow signs in on the user's own Distral server. Conflict reconciliation is deterministic by default; opt-in `use_llm_assist` is off unless enabled by an admin.

## 2. Cursor Marketplace & `cursor.directory`

- **Cursor Marketplace Portal:** https://cursor.com/marketplace/publish
  - **Repository:** `https://github.com/Distral-Docs/distral-plugin`
  - **Marketplace manifest:** `.cursor-plugin/marketplace.json` (plugin: `distral-docs`, source: `./plugins/cursor`)
  - **Install deep link:** `cursor://anysphere.cursor-deeplink/mcp/install?name=distral&config=eyJ1cmwiOiJodHRwczovL21jcC5kaXN0cmFsLmFwcC9tY3AifQ==`
  - **Category:** Developer Tools / Productivity
  - **Tags:** `mcp`, `knowledge-base`, `documentation`, `memory`, `git`
- **`cursor.directory`:** Submit under the **Distral Docs** organization (`https://github.com/Distral-Docs/distral-plugin`, plugin path `plugins/cursor`, rules in `plugins/cursor/rules/distral-docs.mdc`).

## 3. GitHub MCP Registry

- **Contact:** `partnerships@github.com`
- **Email draft:**

> **Subject:** GitHub MCP Registry submission: Distral Docs (`io.github.Distral-Docs/distral-docs`)
>
> Hi GitHub MCP team,
>
> We'd like to submit **Distral Docs** for inclusion in the GitHub MCP Registry.
>
> - **Official MCP Registry name:** `io.github.Distral-Docs/distral-docs` (published and active at `v0.24.1`: https://registry.modelcontextprotocol.io/v0/servers?search=distral) <!-- x-release-please-version -->
> - **Source repository:** https://github.com/Distral-Docs/distral-app (Apache-2.0)
> - **Remote Streamable HTTP endpoint:** `https://mcp.distral.app/mcp` (OAuth 2.1 + PKCE `S256`, DCR/CIMD)
> - **Read-only preview endpoint:** `https://demo.distral.app/mcp` (no authentication required)
> - **Summary:** Model-agnostic, Git-backed Markdown knowledge base with 33 MCP tools, scoped `?tools=` profiles (e.g. `?tools=coding`), batch `read_page`, revision-checked writes, `<!-- distral:lock -->` protected blocks, and evidence-based conflict reconciliation.
> - **VS Code install link:** `vscode:mcp/install?%7B%22name%22%3A%22distral%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fmcp.distral.app%2Fmcp%22%7D`
>
> Happy to provide any additional security, OAuth, or review details.
>
> Best,  
> Atreya — Distral Docs (`support@distral.app`)

## 4. Smithery

- **Portal:** https://smithery.ai/
- **Repository:** `https://github.com/Distral-Docs/distral-app` (`smithery.yaml` at repo root)
- **Transport:** Remote Streamable HTTP (`https://mcp.distral.app/mcp`)
- **Auth:** OAuth 2.1 (optional `tools` profile parameter in `configSchema`)
- **Categories / Tags:** Knowledge Management, Documentation, `mcp`, `git`, `markdown`, `self-hosted`

## 5. Glama

- **Portals:** https://glama.ai/mcp/servers and https://glama.ai/mcp/connectors
- **Repository:** `https://github.com/Distral-Docs/distral-app`
- **Connector Endpoint:** `https://mcp.distral.app/mcp` (OAuth 2.1) — or `https://demo.distral.app/mcp` for unauthenticated read-only inspection
- **Note:** Once listed on Glama, add the Glama badge/backlink to `README.md` (and `distral.app`) to unblock PRs to `punkpeye/awesome-mcp-servers` and `punkpeye/awesome-remote-mcp-servers`.

## 6. mcp.so

- **Portal:** https://mcp.so/ (also covers `wong2/awesome-mcp-servers` via https://mcpservers.org/submit)
- **Server Name:** Distral Docs
- **URL:** `https://github.com/Distral-Docs/distral-app`
- **Endpoint:** `https://mcp.distral.app/mcp` (Streamable HTTP, OAuth 2.1)
- **Description:** Open-source (Apache-2.0), self-hosted knowledge base and 33-tool Streamable HTTP MCP server backed by plain Markdown in Git and SQLite FTS5, with scoped `?tools=` profiles, batch `read_page`, revision-checked writes, locked sections, and conflict reconciliation.

## 7. `awesome-mcp-servers` PR Bullet

```markdown
- [Distral-Docs/distral-app](https://github.com/Distral-Docs/distral-app) ![TypeScript](https://img.shields.io/badge/-TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white) ![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg?style=flat-square) - Open-source, self-hosted knowledge base and Streamable HTTP MCP server (33 tools, scoped `?tools=` profiles, batch `read_page`, OAuth 2.1 + PATs) backed by plain Markdown in Git and SQLite FTS5, with revision-checked writes, `distral:lock` blocks, live Yjs collaboration, and evidence-based conflict reconciliation.
```

## 8. Gemini CLI Gallery & Gemini Enterprise

- **Gemini CLI Gallery:** Auto-indexed from public repo `https://github.com/Distral-Docs/distral-plugin` with topic `gemini-cli-extension`, root `gemini-extension.json`, `GEMINI.md`, `commands/distral/*.toml` (`/distral:recall`, `/distral:document`, `/distral:brainstorm`, `/distral:conflicts`), and `skills/`.
- **Install:** `gemini extensions install https://github.com/Distral-Docs/distral-plugin` then `/mcp auth distral`.
- **Note:** GitHub Code Search returned `total_count: 0` on 2026-12-25 (lazy indexing delay for newly synced/tagged repos); re-check once GitHub indexes `gemini-extension.json`.
- **Gemini Enterprise:** Admin creates a confidential OAuth client with redirect URI `https://vertexaisearch.cloud.google.com/oauth-redirect` (PKCE `S256` on) and registers a Custom MCP Server data store (`docs/connectors/gemini-enterprise.md`).

## 9. Grok & Grok Build (xAI)

- **Grok Web / App:** Add remote Streamable HTTP MCP connector `https://mcp.distral.app/mcp` (OAuth 2.1 or Bearer PAT; `?tools=coding` / `?tools=voice` on direct `/mcp` URLs).
- **Grok Build CLI:** `plugins/grok` in `Distral-Docs/distral-plugin` (Agent Plugin 1.0 `plugin.json`, `mcp.json`, `assets/logo.png`, `skills/`). Validate with `grok plugin validate ./plugins/grok`.
- **xAI Responses API:** Remote MCP tool `{ "type": "mcp", "server_label": "distral", "server_url": "https://<host>/mcp?tools=coding" }`.

## 10. OpenCode

- **CLI:** `opencode mcp add distral --url https://mcp.distral.app/mcp` then `opencode mcp auth distral`.
- **Config (OpenCode v2):** `plugins/opencode/opencode.json` (`mcp.servers.distral`, `type: "remote"`, `url: "https://mcp.distral.app/mcp"`).
- **Skills:** Copy `plugins/opencode/skills/*` into `.opencode/skills/` or `~/.config/opencode/skills/`.

## 11. Meta AI Connectors Program, Muse Code & Llama Stack

- **Meta AI Connectors Program (app, web, AI glasses):** Register MCP server `https://mcp.distral.app/mcp` (or `?tools=voice` on direct `/mcp` URLs) in the Meta AI Developer Center with OAuth 2.1 + PKCE `S256`. All 33 tools expose `title`, `readOnlyHint`, `destructiveHint`, and `openWorldHint`.
- **Muse Code:** `plugins/meta-ai` in `Distral-Docs/distral-plugin` (`plugin.json`, `mcp.json`, `assets/logo.png`, `skills/`).
- **Llama Stack:** `uvx --with llama-stack-client llama-stack-client toolgroups register "mcp::distral" --provider-id="model-context-protocol" --mcp-endpoint="https://mcp.distral.app/mcp"` (also packaged as `plugins/meta-ai/llama-stack-toolgroup.json`).
