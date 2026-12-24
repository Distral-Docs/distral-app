# Distral Docs for ChatGPT (directory package)

The package OpenAI's developer dashboard takes for a ChatGPT directory listing: `plugin.json` (listing, onboarding skill, reviewer test cases), `mcp.json` (the one remote MCP server, `https://mcp.distral.app/mcp`, OAuth with dynamic client registration), `skills/use-distral`, and `assets/`. For direct connections, append `?tools=voice` or `?tools=reader` to scope the toolset profile.

Build the ZIP with `scripts/package-chatgpt-plugin.sh`; it checks for the placeholder video URL first. The dashboard validates the package on upload, and its findings win over anything here: fix the package and upload again.

Reviewer credentials never go in the package. Enter them in the dashboard's **Review details** form. The reviewer workspace is described in [deploy/review-workspace](../../deploy/review-workspace/README.md).

Keep `version` in step with releases; `scripts/check-versions.mjs` checks it.
