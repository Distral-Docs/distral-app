import http from 'node:http';
import { toNodeListener } from '@distral/extension-sdk';
import { createHandler } from './extension.js';

// Distral shows the signing secret once, when an admin turns the extension on.
const handler = createHandler({ secret: () => process.env.DISTRAL_SIGNING_SECRET });
const port = Number(process.env.PORT ?? 4000);
http.createServer(toNodeListener(handler)).listen(port, () => {
  console.log(`Extension listening on http://localhost:${port} (manifest at /distral-extension.json)`);
});
