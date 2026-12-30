import { main } from './main.js';
import { logger } from './observability/logger.js';

main().catch((err) => {
  logger.error('failed to start Distral Docs server', { err });
  process.exit(1);
});
