import express, { type Express } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { sql } from 'drizzle-orm';
import type { AppContext } from './context';
import { authRouter } from './auth/routes';
import { requireAuth } from './auth/middleware';
import {
  errorHandler,
  limiter,
  notFoundHandler,
  originCheck,
  requestId,
} from './http/middleware';

export interface RouteModules {
  /** Mounted behind requireAuth at /documents. */
  documents?: (ctx: AppContext) => express.Router;
  /** Mounted behind requireAuth at /conversations. */
  conversations?: (ctx: AppContext) => express.Router;
}

export function createApp(ctx: AppContext, routes: RouteModules = {}): Express {
  const { config, logger } = ctx;
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);

  app.use(requestId());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as unknown as { id: string }).id,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/ready' },
      customProps: (req) => ({ userId: (req as express.Request).auth?.user.id }),
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          url: req.url,
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  // JSON API: lock everything down. The file endpoint relaxes what it needs.
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/ready', async (_req, res) => {
    let database = false;
    try {
      await ctx.db.execute(sql`select 1`);
      database = true;
    } catch (err) {
      logger.warn({ err }, 'readiness: database unreachable');
    }
    const ready = database && ctx.readiness.modelsReady;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'starting',
      database,
      models: ctx.readiness.modelsReady,
      llmConfigured: ctx.ai.llm !== null,
    });
  });

  app.use(originCheck(config.appOrigins));
  app.use(
    limiter({
      keyPrefix: 'global',
      windowMs: 60 * 1000,
      limit: 600,
      message: 'Too many requests. Please slow down.',
    }),
  );

  app.use('/auth', authRouter(ctx));
  const auth = requireAuth(ctx);
  if (routes.documents) app.use('/documents', auth, routes.documents(ctx));
  if (routes.conversations) app.use('/conversations', auth, routes.conversations(ctx));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
