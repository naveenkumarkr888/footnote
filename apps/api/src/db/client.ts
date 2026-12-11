import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema';
import type { Config } from '../config';
import type { Logger } from '../logger';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Anything that can run a query: the root db handle or a transaction. */
export type Queryable = Db | Tx;

export interface Database {
  pool: pg.Pool;
  db: Db;
  close(): Promise<void>;
}

export function createDatabase(
  config: Pick<Config, 'DATABASE_URL' | 'DB_POOL_MAX'>,
  logger: Logger,
): Database {
  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Guard against runaway queries holding connections forever.
    statement_timeout: 60_000,
    application_name: 'footnote-api',
  });
  pool.on('error', (err) => logger.error({ err }, 'idle database client error'));
  const db = drizzle(pool, { schema });
  return {
    pool,
    db,
    close: () => pool.end(),
  };
}
