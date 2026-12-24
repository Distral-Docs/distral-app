import http from 'node:http';
import { toNodeListener } from '@distral/extension-sdk';
import { createHandler } from './extension.js';

const handler = createHandler({ secret: () => process.env.DISTRAL_SIGNING_SECRET });
http.createServer(toNodeListener(handler)).listen(Number(process.env.PORT ?? 4001));
