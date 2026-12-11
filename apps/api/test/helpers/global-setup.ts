import pg from 'pg';
import { createDatabase } from '../../src/db/client';
import { runMigrations } from '../../src/db/migrate';
import { createLogger } from '../../src/logger';
import { adminUrl, TEST_DATABASE_URL } from './db-url';

/** Recreate the test database from scratch and apply every migration, exactly as production does. */
export default async function setup(): Promise<void> {
  const { adminUrl: admin, dbName } = adminUrl(TEST_DATABASE_URL);
  if (!/^[a-z0-9_]+$/.test(dbName) || !dbName.includes('test')) {
    throw new Error(`Refusing to recreate database "${dbName}": name must contain "test"`);
  }
  const client = new pg.Client({ connectionString: admin });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${dbName}`);
  } finally {
    await client.end();
  }

  const logger = createLogger({ LOG_LEVEL: 'silent', isProd: false, isTest: true });
  const database = createDatabase({ DATABASE_URL: TEST_DATABASE_URL, DB_POOL_MAX: 2 }, logger);
  try {
    await runMigrations(database, logger);
  } finally {
    await database.close();
  }
}
