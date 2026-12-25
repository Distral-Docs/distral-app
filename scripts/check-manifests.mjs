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

// 3. Gemini CLI extension manifest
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

// 5. Smithery remote MCP config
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
  `Manifests valid (version ${rootVersion}): server.json, ${marketplaces.length} marketplaces, gemini-extension.json, ${pluginManifestPaths.length} plugin manifests, smithery.yaml.`,
);
