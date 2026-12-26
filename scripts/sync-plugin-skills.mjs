#!/usr/bin/env node
// Mirrors the canonical Distral plugin SKILL.md files from plugins/distral-docs/skills/
// into every client plugin bundle that ships Agent Skills, keeping them byte-identical.
// Run after editing either canonical SKILL.md; scripts/check-manifests.mjs enforces parity.
import fs from 'node:fs';
import path from 'node:path';

const SOURCE_PLUGIN = 'distral-docs';
const TARGET_PLUGINS = ['antigravity', 'codex', 'cursor', 'gemini-cli', 'grok', 'meta-ai', 'opencode'];
const SKILLS = ['recall-context', 'document-implementation'];

let updated = 0;
let unchanged = 0;

for (const skill of SKILLS) {
  const srcPath = path.join('plugins', SOURCE_PLUGIN, 'skills', skill, 'SKILL.md');
  const srcBuf = fs.readFileSync(srcPath);
  for (const plugin of TARGET_PLUGINS) {
    const dstPath = path.join('plugins', plugin, 'skills', skill, 'SKILL.md');
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    let existing = null;
    try {
      existing = fs.readFileSync(dstPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (existing !== null && existing.equals(srcBuf)) {
      unchanged += 1;
      continue;
    }
    const tmpPath = `${dstPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, srcBuf);
    fs.renameSync(tmpPath, dstPath);
    console.log(`Synced ${dstPath}`);
    updated += 1;
  }
}

const HOOK_SRC = path.join('plugins', SOURCE_PLUGIN, 'hooks', 'distral-sync-hook.mjs');
const HOOK_TARGETS = ['antigravity'];
const hookBuf = fs.readFileSync(HOOK_SRC);
for (const plugin of HOOK_TARGETS) {
  const dstPath = path.join('plugins', plugin, 'hooks', 'distral-sync-hook.mjs');
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  let existing = null;
  try {
    existing = fs.readFileSync(dstPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (existing !== null && existing.equals(hookBuf)) {
    unchanged += 1;
    continue;
  }
  const tmpPath = `${dstPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, hookBuf);
  fs.renameSync(tmpPath, dstPath);
  console.log(`Synced ${dstPath}`);
  updated += 1;
}

console.log(`Plugin skills in sync (${updated} updated, ${unchanged} unchanged).`);
