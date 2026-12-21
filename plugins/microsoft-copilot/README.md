# Distral Docs for Microsoft Copilot

Connect **Microsoft Copilot Studio**, **Microsoft 365 Copilot**, or **GitHub Copilot** to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Method 1: Copilot Studio MCP wizard (recommended)

1. Open [Microsoft Copilot Studio](https://copilotstudio.microsoft.com/) and select your agent.
2. Go to **Tools → Add a tool → Model Context Protocol**.
3. Fill in:
   - **Server Name:** `DistralDocs`
   - **Server URL:** `https://mcp.distral.app/mcp` (or `https://docs.example.com/mcp` / `https://cloud.distral.app/w/<workspace>/mcp`)
   - **Description:** Shared, versioned knowledge base for team decisions, architecture, and runbooks.
4. Choose **OAuth 2.0** (or **API Key** with a Bearer Personal Access Token `dst_pat_...`).
5. Click **Create**, then **Create connection** and sign in. Copilot Studio discovers all Distral MCP tools automatically.

## Method 2: Power Platform custom connector

Import [`connector.openapi.yaml`](./connector.openapi.yaml) under **Power Apps / Power Automate → Custom connectors → New custom connector → Import an OpenAPI file** (`x-ms-agentic-protocol: mcp-streamable-1.0`). Replace `host`, `authorizationUrl`, and `tokenUrl` if self-hosting, then bind the connector to your Copilot Studio agent.

## GitHub Copilot (VS Code & JetBrains)

- **VS Code:** `code --add-mcp '{"name":"distral","type":"http","url":"https://mcp.distral.app/mcp"}'`
- **JetBrains:** See [`../jetbrains/README.md`](../jetbrains/README.md).
