import http from 'node:http';
import { toNodeListener } from '@distral/extension-sdk';
import { createHandler } from './extension.js';

const handler = createHandler({
  secret: () => process.env.DISTRAL_SIGNING_SECRET,
  baseUrl: process.env.JIRA_BASE_URL ?? '',
  email: process.env.JIRA_EMAIL ?? '',
  apiToken: process.env.JIRA_API_TOKEN ?? '',
  projectKeys: (process.env.JIRA_PROJECT_KEYS ?? '').split(','),
});
const port = Number(process.env.PORT ?? 4011);
http.createServer(toNodeListener(handler)).listen(port, () => {
  console.log(`Extension listening on http://localhost:${port} (manifest at /distral-extension.json)`);
});
