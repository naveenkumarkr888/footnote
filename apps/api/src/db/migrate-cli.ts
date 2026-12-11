/** `npm run db:migrate`: apply migrations and exit. Usable as a Railway pre-deploy command. */
import '../env';
import { loadConfig } from '../config';
import { createLogger } from '../logger';
import { createDatabase } from './client';
import { runMigrations } from './migrate';

const config = loadConfig();
const logger = createLogger(config);
const database = createDatabase(config, logger);

try {
  await runMigrations(database, logger);
} catch (err) {
  logger.fatal({ err }, 'migration failed');
  process.exitCode = 1;
} finally {
  await database.close();
}
