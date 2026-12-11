import './env';
import { createServer, type Server } from 'node:http';
import { loadConfig } from './config';
import { createLogger } from './logger';
import { createDatabase } from './db/client';
import { runMigrations } from './db/migrate';
import { createAiServices, warmupAi } from './ai';
import { createApp } from './app';
import { listen } from './http/listen';
import { documentsRouter } from './documents/routes';
import { conversationsRouter } from './chat/routes';
import { startWorker, type WorkerHandle } from './jobs/worker';
import type { AppContext } from './context';

const config = loadConfig();
const logger = createLogger(config);

process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled promise rejection'));
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});

/**
 * One image, three roles (PROCESS_ROLE): `api` serves HTTP, `worker` runs
 * ingestion and summary jobs, `all` does both. Start small with `all`, then
 * split them to scale independently: the job queue lives in Postgres.
 */
async function main(): Promise<void> {
  const database = createDatabase(config, logger);
  if (config.MIGRATE_ON_START) await runMigrations(database, logger);

  const ai = createAiServices(config, logger);
  const ctx: AppContext = { config, logger, database, db: database.db, ai, readiness: { modelsReady: false } };

  let server: Server | null = null;
  if (config.PROCESS_ROLE !== 'worker') {
    const app = createApp(ctx, { documents: documentsRouter, conversations: conversationsRouter });
    server = createServer(app);
    // Outlive the proxy's idle timeout so it never reuses a connection we just closed.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    const host = await listen(server, config.PORT, config.HOST);
    logger.info({ host, port: config.PORT, role: config.PROCESS_ROLE }, 'api listening');
  }

  // Serve /health immediately; /ready turns green once the models are loaded.
  let worker: WorkerHandle | null = null;
  warmupAi(ai, logger)
    .then(() => {
      ctx.readiness.modelsReady = true;
      if (config.PROCESS_ROLE !== 'api') worker = startWorker(ctx);
    })
    .catch((err: unknown) => {
      logger.fatal({ err }, 'could not load the embedding models');
      process.exit(1);
    });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      logger.warn('graceful shutdown timed out');
      process.exit(1);
    }, 25_000);
    force.unref();
    await Promise.allSettled([
      server ? new Promise<void>((resolve) => server!.close(() => resolve())) : Promise.resolve(),
      worker ? worker.stop() : Promise.resolve(),
    ]);
    await database.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'startup failed');
  process.exit(1);
});
