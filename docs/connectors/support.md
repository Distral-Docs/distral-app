# Support — Distral Docs

> **Scope: Distral's hosted service only (Distral Cloud and its directory-listed connectors).** This is not a policy for self-hosted Distral Docs. If you run your own instance under the Apache-2.0 license, you are its operator and these pages don't apply to it; publish your own. The app does not serve these pages.

**Documentation:** https://github.com/Distral-Docs/distral-app#readme
**Connect a client:** [client-compatibility.md](../client-compatibility.md)
**Bug reports and feature requests:** https://github.com/Distral-Docs/distral-app/issues
**Security issues:** see [SECURITY.md](../../SECURITY.md). Please don't open a public issue.
**Hosted service (Distral Cloud) support:** atreyavis@gmail.com

## Common connection problems

- **"Couldn't connect" from Claude or ChatGPT.** The server must be on public HTTPS, and `BASE_URL` must match the address the client uses. Check that `https://<host>/.well-known/oauth-protected-resource` returns JSON with no login page or proxy interstitial in front of it.
- **Sign-in loops or "redirect_uri mismatch".** Disconnect the connector in the client and add it again so it registers fresh.
- **Coding agent gets 401.** The PAT may be revoked or missing a scope. Mint a new one from **MCP Tokens & Setup** in the web app.
