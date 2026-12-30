# Distral Docs

**One memory for every AI assistant and coding agent.**

Brainstorm in Claude or ChatGPT, build in Claude Code or Cursor. When something is worth keeping, say so. Distral saves it as a Markdown page in a Git repo you own, and every assistant and teammate reads that page next.

[Website](https://distral.app) · [Live demo](https://demo.distral.app) · [Docs](docs/README.md)

[![Release](https://img.shields.io/github/v/release/Distral-Docs/distral-app?sort=semver)](https://github.com/Distral-Docs/distral-app/releases)
[![CI](https://github.com/Distral-Docs/distral-app/actions/workflows/ci.yml/badge.svg)](https://github.com/Distral-Docs/distral-app/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-dark.png">
  <img src="docs/images/app-light.png" alt="A decision page in Distral, written by Claude, with a comment thread where Claude Code answers a teammate's question">
</picture>

## Why Distral

- **Works with what you use.** Chatbots and coding agents connect to one MCP address.
- **Agents can't overwrite people.** Out-of-date edits are refused, clashes wait for review, and locked sections stay word for word.
- **Facts agents can look up.** Pages have [typed properties and links](docs/ontology.md), like an owner, a status, or "depends on".
- **Your files.** Plain Markdown in Git. Clone it, search it, revert it.
- **Easy to run.** One container, with no Postgres or Redis.

## Quickstart

**1. Start a server.** You only need Docker.

```bash
curl -fsSL https://distral.app/install | bash
```

Open the setup link it prints and choose a password. Run the same command again to upgrade. Installs are counted; [see what is sent, or turn it off](docs/deployment-and-oidc.md#install-counts).

**2. Connect an assistant.** In Claude Code, on the same computer:

```bash
claude mcp add --transport http distral http://127.0.0.1:3333/mcp
```

Then type `/mcp` in Claude Code to sign in.

Setup for [Cursor](docs/client-compatibility.md#cursor), [VS Code](docs/client-compatibility.md#vs-code-and-github-copilot), [Codex](docs/client-compatibility.md#openai-codex), [Gemini CLI](docs/client-compatibility.md#gemini-cli) and [others](docs/client-compatibility.md#client-configuration-examples) is just as short. [Claude](docs/client-compatibility.md#claude-on-the-web-and-desktop) and [ChatGPT](docs/client-compatibility.md#chatgpt) on the web need a server they can reach over [HTTPS](docs/deployment-and-oidc.md).

**3. Save something.** Ask your assistant: *"Save this decision to Distral."*

## Editions

- **Community:** everything here outside `ee/`. Free, Apache-2.0. An owner runs it, and members read and edit everything.
- **[Cloud](https://cloud.distral.app):** we run it for you, and you choose each person's role and spaces. Invite-only beta; ask at support@distral.app.
- **Enterprise:** SCIM, enforced single sign-on and audit export. In development, under a [commercial license](ee/README.md).

## More

[Architecture](docs/architecture.md) · [MCP tools](docs/mcp-tools.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Get help](.github/SUPPORT.md)
