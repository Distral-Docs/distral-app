# Connect Distral to Gemini Enterprise

Gemini Enterprise connects to MCP servers through a **Custom MCP Server** data store. Unlike Claude and ChatGPT, it does not register itself: a Gemini Enterprise admin pastes a client ID and secret that your Distral server issued. Distral creates these in the web app.

Google's guide: [Set up your custom MCP server data store](https://docs.cloud.google.com/gemini/enterprise/docs/connectors/custom-mcp-server/set-up-custom-mcp-server).

## Before you start

- Your Distral server must be on public **HTTPS** with a publicly trusted certificate, and its hostname must resolve to IPv4. `BASE_URL` must be that public address.
- You need a Distral **admin** account, and a Google Cloud account with the Discovery Engine Editor role on the Gemini Enterprise project.
- If an org policy restricts custom MCP data stores, allow your Distral domain (the domain only, not the full URL).

## 1. Create the OAuth client in Distral

1. Open Distral, then **MCP & API Keys**.
2. Under **OAuth clients**, pick **Gemini Enterprise**. The redirect URI `https://vertexaisearch.cloud.google.com/oauth-redirect` is filled in.
3. Click **Create OAuth client**.
4. Copy the values it shows. **The client secret is shown once.** If you lose it, delete the client and create a new one.

Admins can do the same over the API:

```bash
curl -X POST https://docs.example.com/api/admin/oauth-clients \
  -H "Authorization: Bearer $ADMIN_PAT" -H "content-type: application/json" \
  -d '{"client_name":"Gemini Enterprise","redirect_uris":["https://vertexaisearch.cloud.google.com/oauth-redirect"]}'
```

The admin PAT needs the `admin` scope.

## 2. Add the data store in Gemini Enterprise

In the Google Cloud console, open **Gemini Enterprise → Apps →** your app **→ Connected data stores → New data store**, search for **Custom MCP Server** and click **Add MCP server**. Under **Authentication settings** choose **OAuth 2.0** and fill in:

| Gemini Enterprise field | Value |
| --- | --- |
| MCP Server URL | `https://docs.example.com/mcp` |
| Authorization URL | `https://docs.example.com/oauth/authorize` |
| Authorization URL Parameters | Leave empty |
| Token URL | `https://docs.example.com/oauth/token` |
| Client ID | `dst_app_…` from step 1 |
| Client Secret | The secret from step 1 |
| Scopes | `knowledge:read knowledge:write offline_access` |
| Enable PKCE Support | **On** (Distral requires PKCE `S256`) |
| Use HTTP Basic Authentication | Either setting works |

Use `knowledge:read offline_access` for read-only access. Distral always issues a refresh token; `offline_access` is accepted and ignored.

Click **Verify Auth**. You'll be sent to Distral to sign in and approve. Then click **Continue**, name the connector, click **Create**, and wait until it shows **Active**. Finally, enable the actions (Distral tools) you want people to use.

## How access works

- Each Gemini Enterprise user signs in to Distral once. Their Distral role and workspace grants limit what Gemini can read or change, the same as in the web app.
- Access tokens last 6 hours and refresh tokens rotate on every use.
- To cut Gemini Enterprise off, delete its client under **OAuth clients**. Its access tokens stop working at once and its refresh tokens are removed.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `invalid_client` on Verify Auth | Wrong client secret, or the client was deleted. Create a new client. |
| `invalid_redirect_uri` / redirect mismatch | The client's redirect URI isn't exactly `https://vertexaisearch.cloud.google.com/oauth-redirect`. |
| PKCE error | **Enable PKCE Support** is off. |
| Gemini can't reach the server | `BASE_URL` isn't public HTTPS, the certificate chain is incomplete, or the host is IPv6-only. |
