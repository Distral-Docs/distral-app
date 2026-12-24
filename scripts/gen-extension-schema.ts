// Writes docs/extensions/distral-extension.schema.json from the manifest schema in
// packages/shared/src/extensions.ts. A test fails when the file is out of date.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extensionManifestJsonSchema } from '../packages/shared/src/extensions.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs/extensions/distral-extension.schema.json');
fs.writeFileSync(out, `${JSON.stringify(extensionManifestJsonSchema(), null, 2)}\n`);
console.log(`Wrote ${path.relative(root, out)}`);
