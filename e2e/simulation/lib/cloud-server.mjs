// The simulated companies give people different roles, so their server runs with Cloud's features.
import { CLOUD_FEATURES } from '../../../apps/server/dist/features.js';
import { main } from '../../../apps/server/dist/main.js';

await main({ features: CLOUD_FEATURES });
