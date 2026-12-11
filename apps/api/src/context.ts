import type { Config } from './config';
import type { Logger } from './logger';
import type { Database, Db } from './db/client';
import type { AiServices } from './ai/types';

/** Everything a request handler or job needs, passed explicitly (no module-level singletons). */
export interface AppContext {
  config: Config;
  logger: Logger;
  database: Database;
  db: Db;
  ai: AiServices;
  /** True once models are loaded and the database is reachable. */
  readiness: { modelsReady: boolean };
}
