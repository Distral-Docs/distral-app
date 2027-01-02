#!/usr/bin/env node
// Exports the SDK example manifests into JSON files matching
// Distral-Docs/extensions/manifests/*.json. Run with:
//   npx tsx --tsconfig sdk/extension-sdk/tsconfig.examples.json scripts/export-example-manifests.mjs <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { manifest as starter } from '../sdk/extension-sdk/examples/starter/extension.js';
import { manifest as opmlImport } from '../sdk/extension-sdk/examples/opml-import/extension.js';
import { manifest as barChart } from '../sdk/extension-sdk/examples/bar-chart/extension.js';
import { manifest as linear } from '../sdk/extension-sdk/examples/linear-sync/extension.js';
import { manifest as jira } from '../sdk/extension-sdk/examples/jira-sync/extension.js';

const SCHEMA_URL =
  'https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json';

const outDir = process.argv[2];
if (!outDir) {
  console.error('Usage: npx tsx scripts/export-example-manifests.mjs <outDir>');
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

for (const manifest of [starter, opmlImport, barChart, linear, jira]) {
  const ordered = {
    $schema: SCHEMA_URL,
    ...manifest,
  };
  const outPath = path.join(outDir, `${manifest.id}.json`);
  fs.writeFileSync(outPath, `${JSON.stringify(ordered, null, 2)}\n`);
  console.log(`Wrote ${outPath}`);
}
