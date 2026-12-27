#!/usr/bin/env node
// Apache-2.0 code must not depend on code under ee/ (commercial license).
// Community builds leave ee/ out entirely, so an import across the line would
// also break them. CI runs this check.
import fs from 'node:fs';
import path from 'node:path';

const roots = ['packages', 'apps', 'sdk', 'actions', 'scripts', 'e2e'];
const skipDirs = new Set(['node_modules', 'dist', 'dev-dist', 'test-results', 'playwright-report']);
const pattern =
  /(?:from\s+|import\s+|import\s*\(\s*|require\s*\(\s*)['"](@distral\/ee-[^'"]*|(?:\.\.?\/)+(?:[^'"]*\/)?ee\/[^'"]*)['"]/g;

const problems = [];
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(c|m)?[jt]sx?$/.test(entry.name) && full !== 'scripts/check-ee-boundary.mjs') {
      const text = fs.readFileSync(full, 'utf8');
      for (const m of text.matchAll(pattern)) {
        const target = m[1];
        // A relative path only crosses the line if it resolves into <repo>/ee/.
        if (!target.startsWith('@distral/')) {
          const resolved = path.relative(process.cwd(), path.resolve(path.dirname(full), target));
          if (!resolved.startsWith(`ee${path.sep}`)) continue;
        }
        const line = text.slice(0, m.index).split('\n').length;
        problems.push(`${full}:${line} imports ${target}`);
      }
    }
  }
}
roots.forEach(walk);

for (const file of [
  'packages/shared/package.json',
  'packages/core/package.json',
  'apps/server/package.json',
  'apps/web/package.json',
  'apps/gateway/package.json',
  'sdk/extension-sdk/package.json',
]) {
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies })) {
    if (dep.startsWith('@distral/ee-')) problems.push(`${file} depends on ${dep}`);
  }
}

if (problems.length) {
  console.error('Apache-2.0 code must not use code from ee/ (see ee/README.md):');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('No Apache-2.0 code depends on ee/.');
