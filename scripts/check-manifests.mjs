#!/usr/bin/env node
// Validates MCP Registry, plugin marketplace, extension, and Smithery manifests.
// Checks valid JSON, matching versions against root package.json, and that every
// referenced relative path exists on disk. Run in CI right after check-versions.mjs.
import fs from 'node:fs';
import path from 'node:path';

const errors = [];

const fail = (where, message) => {
  errors.push(`${where}: ${message}`);
};

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(file, `invalid JSON (${err.message})`);
    return null;
  }
};

const checkRelativePath = (where, baseDir, relPath, label) => {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    fail(where, `${label} must be a non-empty relative path string`);
    return;
  }
  if (/^https?:\/\//.test(relPath)) return;
  const resolved = path.resolve(baseDir, relPath);
  if (!fs.existsSync(resolved)) {
    fail(where, `${label} references missing path "${relPath}" (resolved to ${resolved})`);
  }
};

const rootPkg = readJson('package.json');
const rootVersion = rootPkg?.version;
if (typeof rootVersion !== 'string' || rootVersion.length === 0) {
  fail('package.json', 'missing string version');
}

// 1. Official MCP Registry manifest (server.json)
const serverJson = readJson('server.json');
if (serverJson) {
  if (typeof serverJson.name !== 'string' || !serverJson.name.includes('/')) {
    fail('server.json', 'missing valid reverse-DNS name');
  }
  if (serverJson.version !== rootVersion) {
    fail('server.json', `version "${serverJson.version}" does not match package.json "${rootVersion}"`);
  }
  if (!Array.isArray(serverJson.remotes) || serverJson.remotes.length === 0) {
    fail('server.json', 'remotes must be a non-empty array');
  }
}

// 2. Marketplace manifests
const marketplaces = [
  '.claude-plugin/marketplace.json',
  '.cursor-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
];
for (const file of marketplaces) {
  const data = readJson(file);
  if (!data) continue;
  if (data.version !== undefined && data.version !== rootVersion) {
    fail(file, `version "${data.version}" does not match package.json "${rootVersion}"`);
  }
  if (!Array.isArray(data.plugins) || data.plugins.length === 0) {
    fail(file, 'plugins must be a non-empty array');
    continue;
  }
  for (const [idx, entry] of data.plugins.entries()) {
    const label = `${file} plugins[${idx}]`;
    if (entry.version !== undefined && entry.version !== rootVersion) {
      fail(label, `version "${entry.version}" does not match package.json "${rootVersion}"`);
    }
    checkRelativePath(label, '.', entry.source, 'source');
  }
}

// 3. Gemini CLI extension manifest, custom commands, and skills
const geminiPath = 'plugins/gemini-cli/gemini-extension.json';
const gemini = readJson(geminiPath);
if (gemini) {
  if (gemini.version !== rootVersion) {
    fail(geminiPath, `version "${gemini.version}" does not match package.json "${rootVersion}"`);
  }
  if (gemini.contextFileName !== undefined) {
    checkRelativePath(geminiPath, 'plugins/gemini-cli', gemini.contextFileName, 'contextFileName');
  }
}
const geminiCommandsDir = 'plugins/gemini-cli/commands/distral';
if (!fs.existsSync(geminiCommandsDir)) {
  fail(geminiCommandsDir, 'missing Gemini CLI custom commands directory');
} else {
  const tomlFiles = fs.readdirSync(geminiCommandsDir).filter((f) => f.endsWith('.toml'));
  if (tomlFiles.length === 0) {
    fail(geminiCommandsDir, 'must contain at least one .toml command file');
  }
  for (const file of tomlFiles) {
    const full = path.join(geminiCommandsDir, file);
    const body = fs.readFileSync(full, 'utf8');
    if (!/^description\s*=\s*["'].+["']/m.test(body)) {
      fail(full, 'missing non-empty description string');
    }
    if (!/^prompt\s*=\s*("""[\s\S]+?"""|["'].+["'])/m.test(body)) {
      fail(full, 'missing non-empty prompt string');
    }
  }
}
const geminiSkillsDir = 'plugins/gemini-cli/skills';
if (!fs.existsSync(geminiSkillsDir)) {
  fail(geminiSkillsDir, 'missing Gemini CLI skills directory');
} else {
  const skillDirs = fs.readdirSync(geminiSkillsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  if (skillDirs.length === 0) {
    fail(geminiSkillsDir, 'must contain at least one skill directory');
  }
  for (const d of skillDirs) {
    const skillFile = path.join(geminiSkillsDir, d.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) {
      fail(skillFile, 'missing SKILL.md');
    }
  }
}

// 4. Every plugin manifest under plugins/
const pluginManifestPaths = [];
if (fs.existsSync('plugins')) {
  for (const entry of fs.readdirSync('plugins', { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join('plugins', entry.name);
    for (const rel of ['plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json']) {
      const full = path.join(dir, rel);
      if (fs.existsSync(full)) {
        pluginManifestPaths.push({ dir, file: full });
      }
    }
  }
}

if (pluginManifestPaths.length === 0) {
  fail('plugins/', 'no plugin.json manifests discovered');
}

for (const { dir, file } of pluginManifestPaths) {
  const data = readJson(file);
  if (!data) continue;
  if (data.version !== rootVersion) {
    fail(file, `version "${data.version}" does not match package.json "${rootVersion}"`);
  }
  if (data.logo !== undefined) {
    checkRelativePath(file, dir, data.logo, 'logo');
  }
  if (data.icon !== undefined) {
    checkRelativePath(file, dir, data.icon, 'icon');
  }
  if (data.rules !== undefined) {
    checkRelativePath(file, dir, data.rules, 'rules');
  }
  if (data.skills !== undefined) {
    checkRelativePath(file, dir, data.skills, 'skills');
  }
  if (typeof data.mcpServers === 'string') {
    checkRelativePath(file, dir, data.mcpServers, 'mcpServers');
  }
  const openai = data.extensions?.['com.openai'];
  if (openai?.interface?.logo !== undefined) {
    checkRelativePath(file, dir, openai.interface.logo, 'extensions.com.openai.interface.logo');
  }
  if (openai?.interface?.composerIcon !== undefined) {
    checkRelativePath(file, dir, openai.interface.composerIcon, 'extensions.com.openai.interface.composerIcon');
  }
  if (openai?.onboardingSkill !== undefined) {
    checkRelativePath(file, dir, openai.onboardingSkill, 'extensions.com.openai.onboardingSkill');
  }
  if (openai?.presentation?.icon !== undefined) {
    checkRelativePath(file, dir, openai.presentation.icon, 'extensions.com.openai.presentation.icon');
  }
}

// 5. OpenCode v2 config
const opencodePath = 'plugins/opencode/opencode.json';
const opencode = readJson(opencodePath);
if (opencode) {
  const distral = opencode.mcp?.servers?.distral;
  if (opencode.mcp?.distral !== undefined) {
    fail(opencodePath, 'uses deprecated top-level mcp.distral; use mcp.servers.distral (OpenCode v2)');
  }
  if (!distral || distral.type !== 'remote') {
    fail(opencodePath, 'mcp.servers.distral.type must be "remote"');
  }
  if (typeof distral?.url !== 'string' || !distral.url.startsWith('https://')) {
    fail(opencodePath, 'mcp.servers.distral.url must be an https:// URL');
  }
  if (distral?.enabled !== undefined) {
    fail(opencodePath, 'mcp.servers.distral must not use deprecated v1 "enabled" field');
  }
}

// 6. Meta AI Llama Stack toolgroup definition
const llamaPath = 'plugins/meta-ai/llama-stack-toolgroup.json';
const llama = readJson(llamaPath);
if (llama) {
  if (typeof llama.toolgroup_id !== 'string' || llama.toolgroup_id.length === 0) {
    fail(llamaPath, 'missing non-empty toolgroup_id');
  }
  if (typeof llama.provider_id !== 'string' || llama.provider_id.length === 0) {
    fail(llamaPath, 'missing non-empty provider_id');
  }
  if (typeof llama.mcp_endpoint?.uri !== 'string' || !llama.mcp_endpoint.uri.startsWith('https://')) {
    fail(llamaPath, 'mcp_endpoint.uri must be an https:// URL');
  }
}

// 7. Single-source skill & icon parity across client plugin bundles
const canonicalSkills = ['recall-context', 'document-implementation'];
const skillTargets = ['antigravity', 'codex', 'cursor', 'gemini-cli', 'grok', 'meta-ai', 'opencode'];
for (const skill of canonicalSkills) {
  const srcPath = path.join('plugins/distral-docs/skills', skill, 'SKILL.md');
  if (!fs.existsSync(srcPath)) {
    fail(srcPath, 'missing canonical SKILL.md');
    continue;
  }
  const srcBuf = fs.readFileSync(srcPath);
  for (const plugin of skillTargets) {
    const dstPath = path.join('plugins', plugin, 'skills', skill, 'SKILL.md');
    if (!fs.existsSync(dstPath) || !fs.readFileSync(dstPath).equals(srcBuf)) {
      fail(dstPath, `drifted from ${srcPath} (run: node scripts/sync-plugin-skills.mjs)`);
    }
  }
}

const canonicalHook = 'plugins/distral-docs/hooks/distral-sync-hook.mjs';
if (!fs.existsSync(canonicalHook)) {
  fail(canonicalHook, 'missing canonical Stop hook script');
} else {
  const hookBuf = fs.readFileSync(canonicalHook);
  const antigravityHook = 'plugins/antigravity/hooks/distral-sync-hook.mjs';
  if (!fs.existsSync(antigravityHook) || !fs.readFileSync(antigravityHook).equals(hookBuf)) {
    fail(antigravityHook, `drifted from ${canonicalHook} (run: node scripts/sync-plugin-skills.mjs)`);
  }
}

const iconParity = [
  ['apps/web/public/icon-512.png', [
    'plugins/chatgpt/assets/logo.png',
    'plugins/cursor/assets/logo.png',
    'plugins/distral-docs/.claude-plugin/icon.png',
    'plugins/grok/assets/logo.png',
    'plugins/meta-ai/assets/logo.png',
  ]],
  ['brand/connectors/icon-128.png', [
    'plugins/codex/assets/logo.png',
    'plugins/chatgpt/assets/composer-icon.png',
    'plugins/antigravity/assets/logo.png',
  ]],
];
for (const [srcPath, targets] of iconParity) {
  if (!fs.existsSync(srcPath)) {
    fail(srcPath, 'missing canonical icon');
    continue;
  }
  const srcBuf = fs.readFileSync(srcPath);
  for (const dstPath of targets) {
    if (!fs.existsSync(dstPath) || !fs.readFileSync(dstPath).equals(srcBuf)) {
      fail(dstPath, `drifted from ${srcPath} (run: python3 scripts/make-icons.py)`);
    }
  }
}

// 8. Smithery remote MCP config
if (!fs.existsSync('smithery.yaml')) {
  fail('smithery.yaml', 'file does not exist');
} else {
  const smithery = fs.readFileSync('smithery.yaml', 'utf8');
  if (!/^startCommand:/m.test(smithery)) fail('smithery.yaml', 'missing startCommand section');
  if (!/type:\s*["']?http["']?/m.test(smithery)) fail('smithery.yaml', 'missing type: http');
  if (!/url:\s*["']?https:\/\/mcp\.distral\.app\/mcp["']?/m.test(smithery)) {
    fail('smithery.yaml', 'missing url: https://mcp.distral.app/mcp');
  }
}

if (errors.length > 0) {
  console.error('Manifest validation failed:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(
  `Manifests valid (version ${rootVersion}): server.json, ${marketplaces.length} marketplaces, gemini-extension.json, ${pluginManifestPaths.length} plugin manifests, skill/icon parity, smithery.yaml.`,
);
