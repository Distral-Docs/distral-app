import http from 'node:http';
import { toNodeListener } from '@distral/extension-sdk';
import { createHandler } from './extension.js';

const secret = process.env.DISTRAL_SIGNING_SECRET ?? process.env.EXTENSION_SECRET ?? '';
if (!secret) throw new Error('Set DISTRAL_SIGNING_SECRET');

const handler = createHandler({ secret });
const port = Number(process.env.PORT ?? 4010);
http.createServer(toNodeListener(handler)).listen(port, () => {
  console.log(`Linear extension listening on http://localhost:${port} (manifest at /distral-extension.json)`);
});
