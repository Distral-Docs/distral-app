import http from 'node:http';
import { toNodeListener } from '@distral/extension-sdk';
import { createHandler } from './extension.js';

const handler = createHandler({
  secret: () => process.env.DISTRAL_SIGNING_SECRET,
  apiKey: process.env.LINEAR_API_KEY ?? '',
  teamKeys: (process.env.LINEAR_TEAM_KEYS ?? '').split(','),
});
const port = Number(process.env.PORT ?? 4010);
http.createServer(toNodeListener(handler)).listen(port, () => {
  console.log(`Extension listening on http://localhost:${port} (manifest at /distral-extension.json)`);
});
