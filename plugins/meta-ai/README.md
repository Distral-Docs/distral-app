# Distral Docs for Meta AI, Muse Code & Llama Stack

Connect **Meta AI** (Meta AI Connectors Program across app/web/AI glasses), **Muse Code**, and **Llama Stack** agents to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## 1. Meta AI Connectors Program (Meta AI app, web & AI glasses)

In the Meta AI Developer Center, register Distral via MCP onboarding:

- **MCP Server URL:** `https://mcp.distral.app/mcp` (or `https://docs.example.com/mcp` / `https://cloud.distral.app/w/<workspace>/mcp`)
- **Voice / glasses profile:** append `?tools=voice` on direct `/mcp` URLs to expose the compact 8-tool voice subset (`search_knowledge`, `read_page`, `create_page`, `update_page`, `capture_brainstorm`, `extract_actions`, `query_knowledge`, `ingest_observation`).
- **Authentication:** OAuth 2.1 with PKCE `S256` (DCR and CIMD supported; RFC 9207 `iss` parameter returned).
- **Tool annotations:** All 33 built-in tools declare `title`, `readOnlyHint`, `destructiveHint`, and `openWorldHint` for read/write classification during review.
- **Policy URLs:** Privacy `https://distral.app/privacy` · Terms `https://distral.app/terms` · Support `https://distral.app/support`

## 2. Muse Code

Configure the Streamable HTTP MCP server using [`mcp.json`](./mcp.json) (OAuth 2.1 or `Authorization: Bearer dst_pat_...`):

```json
{
  "mcpServers": {
    "distral": {
      "type": "http",
      "url": "https://mcp.distral.app/mcp"
    }
  }
}
```

This directory also ships [`plugin.json`](./plugin.json), `assets/logo.png`, and [`skills/`](./skills/) (`recall-context` and `document-implementation`).

## 3. Llama Stack (`mcp_endpoint`)

Register Distral as a dynamic MCP tool group using `llama-stack-client` (see [`llama-stack-toolgroup.json`](./llama-stack-toolgroup.json)):

```bash
uvx --with llama-stack-client llama-stack-client toolgroups register "mcp::distral" \
  --provider-id="model-context-protocol" \
  --mcp-endpoint="https://mcp.distral.app/mcp"
```

### Python

```python
from llama_stack_client import LlamaStackClient

client = LlamaStackClient(base_url="http://localhost:8321")
client.toolgroups.register(
    toolgroup_id="mcp::distral",
    provider_id="model-context-protocol",
    mcp_endpoint={"uri": "https://docs.example.com/mcp?tools=coding"},
)
```

### TypeScript

```ts
await client.toolgroups.register({
  toolgroup_id: 'mcp::distral',
  provider_id: 'model-context-protocol',
  mcp_endpoint: { uri: 'https://docs.example.com/mcp?tools=coding' },
});
```

For headless Llama Stack runners, point `uri` directly at your self-hosted or Cloud workspace `/mcp` endpoint (optionally appending `?tools=coding` or `?tools=reader`) and pass `Authorization: Bearer dst_pat_...` in your MCP transport headers.
