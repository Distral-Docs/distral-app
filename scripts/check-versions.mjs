#!/usr/bin/env node
// The release version lives in the root package.json. Every workspace
// package.json and the lockfile must match it. CI runs this so a hand edit
// (or a release PR that missed a file) fails loudly.
import fs from 'node:fs';

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const root = read('package.json').version;
const manifest = read('.release-please-manifest.json')['.'];
const lock = read('package-lock.json');
const workspaces = ['packages/shared', 'packages/core', 'apps/server', 'apps/web', 'apps/gateway', 'ee/packages/licensing', 'ee/packages/audit', 'ee/packages/scim', 'ee/packages/server'];

const found = [
  ['.release-please-manifest.json', manifest],
  ['package-lock.json (root)', lock.packages?.['']?.version],
  ...workspaces.map((w) => [`${w}/package.json`, read(`${w}/package.json`).version]),
  ...workspaces.map((w) => [`package-lock.json (${w})`, lock.packages?.[w]?.version]),
  // Claude Code pins plugin users to this version, so it must move with releases.
  ['plugins/distral-docs/.claude-plugin/plugin.json', read('plugins/distral-docs/.claude-plugin/plugin.json').version],
  // The ChatGPT directory package shows this version in its release notes.
  ['plugins/chatgpt/plugin.json', read('plugins/chatgpt/plugin.json').version],
  // The Antigravity plugin shows this version in its manifest.
  ['plugins/antigravity/plugin.json', read('plugins/antigravity/plugin.json').version],
  // The Gemini CLI extension shows this version in its manifest.
  ['plugins/gemini-cli/gemini-extension.json', read('plugins/gemini-cli/gemini-extension.json').version],
  // The Codex plugin and marketplace show this version.
  ['plugins/codex/plugin.json', read('plugins/codex/plugin.json').version],
  ['.agents/plugins/marketplace.json', read('.agents/plugins/marketplace.json').plugins?.[0]?.version],
  // The Cursor plugin shows this version in its manifest.
  ['plugins/cursor/.cursor-plugin/plugin.json', read('plugins/cursor/.cursor-plugin/plugin.json').version],
  // The Grok and Meta AI Agent Plugin 1.0 manifests carry the release version.
  ['plugins/grok/plugin.json', read('plugins/grok/plugin.json').version],
  ['plugins/meta-ai/plugin.json', read('plugins/meta-ai/plugin.json').version],
  // The MCP Registry entry is published from this file on each release.
  ['server.json', read('server.json').version],
  // The Helm chart runs the image of its own version.
  ...['version', 'appVersion'].map((key) => [
    `deploy/helm/distral/Chart.yaml (${key})`,
    fs.readFileSync('deploy/helm/distral/Chart.yaml', 'utf8').match(new RegExp(`^${key}: "?([^"\\s]+)`, 'm'))?.[1],
  ]),
];
const wrong = found.filter(([, v]) => v !== root);
if (wrong.length) {
  console.error(`Version is ${root} in package.json, but:`);
  for (const [where, v] of wrong) console.error(`  ${where}: ${v}`);
  process.exit(1);
}
console.log(`All versions are ${root}.`);
