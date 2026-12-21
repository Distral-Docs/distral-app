# Distral Docs for JetBrains (AI Assistant & Junie)

Connect JetBrains IDEs (IntelliJ IDEA, WebStorm, PyCharm, GoLand, Rider, etc.) using **Junie** or **JetBrains AI Assistant** to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Junie configuration

Place [`mcp.json`](./mcp.json) in either location:

- **Global (all projects):** `~/.junie/mcp/mcp.json`
- **Project-scoped:** `<project-root>/.junie/mcp/mcp.json`

```json
{
  "mcpServers": {
    "distral": {
      "url": "https://mcp.distral.app/mcp"
    }
  }
}
```

Do not add a `"type"` property in Junie's `mcp.json`. Run `/mcp authorize` inside Junie to complete OAuth sign-in.

For a self-hosted server or Distral Cloud workspace, replace the URL with `https://docs.example.com/mcp` or `https://cloud.distral.app/w/<workspace>/mcp`.

## Personal Access Token

```json
{
  "mcpServers": {
    "distral": {
      "url": "https://docs.example.com/mcp",
      "headers": {
        "Authorization": "Bearer dst_pat_REPLACE_WITH_TOKEN"
      }
    }
  }
}
```

## JetBrains AI Assistant

Open **Settings → Tools → AI Assistant → Model Context Protocol (MCP)**, click **Add**, and import the JSON above (or add as a Streamable HTTP server pointing at your `/mcp` URL).
