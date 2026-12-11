import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { rateLimit, ipKeyGenerator, type Options as RateLimitOptions } from 'express-rate-limit';
import type { Logger } from '../logger';
import { AppError } from './errors';

const REQUEST_ID_RE = /^[\w-]{8,128}$/;

export function requestId(): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    const id = incoming && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
    (req as Request & { id: string }).id = id;
    res.setHeader('x-request-id', id);
    next();
  };
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF defense in depth (cookies are already SameSite=Lax). A state-changing
 * request from a browser must come from our own origin: either one listed in
 * APP_ORIGIN, or the host the browser actually addressed (forwarded by the web
 * proxy), so a fresh deployment works without extra configuration.
 */
export function originCheck(allowedOrigins: string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    if (!UNSAFE_METHODS.has(req.method)) return next();
    if (req.get('sec-fetch-site') === 'cross-site') {
      return next(new AppError('FORBIDDEN', 'Cross-site request blocked'));
    }
    const origin = req.get('origin');
    if (!origin) return next(); // Non-browser client: it cannot hold a victim's cookie.
    if (allowed.has(origin)) return next();
    const host = req.get('x-forwarded-host') ?? req.get('host');
    try {
      if (host && new URL(origin).host === host.split(',')[0]!.trim()) return next();
    } catch {
      // fall through
    }
    next(new AppError('FORBIDDEN', 'Request origin not allowed'));
  };
}

type LimiterOptions = {
  windowMs: number;
  limit: number;
  /** Key by authenticated user instead of IP (falls back to IP). */
  byUser?: boolean;
  message: string;
  skipSuccessfulRequests?: boolean;
  keyPrefix: string;
};

export function limiter(opts: LimiterOptions): RequestHandler {
  const options: Partial<RateLimitOptions> = {
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: opts.skipSuccessfulRequests ?? false,
    keyGenerator: (req) => {
      const userId = opts.byUser ? req.auth?.user.id : undefined;
      return `${opts.keyPrefix}:${userId ?? ipKeyGenerator(req.ip ?? 'unknown')}`;
    },
    handler: (_req, _res, next, options) => {
      const retryAfterSeconds = Math.ceil(options.windowMs / 1000);
      next(new AppError('RATE_LIMITED', opts.message, { retryAfterSeconds }));
    },
  };
  return rateLimit(options);
}

export function notFoundHandler(): RequestHandler {
  return (_req, _res, next) => next(new AppError('NOT_FOUND', 'Route not found'));
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    let appError: AppError;
    if (err instanceof AppError) {
      appError = err;
    } else if (err instanceof multer.MulterError) {
      appError =
        err.code === 'LIMIT_FILE_SIZE'
          ? new AppError('FILE_TOO_LARGE', 'That file is larger than the upload limit')
          : new AppError('VALIDATION_ERROR', 'Upload a single file in the "file" field');
    } else if (isBodyParserError(err)) {
      appError =
        err.type === 'entity.too.large'
          ? new AppError('VALIDATION_ERROR', 'Request body is too large')
          : new AppError('VALIDATION_ERROR', 'Malformed JSON body');
    } else {
      logger.error({ err, reqId: (req as Request & { id?: string }).id }, 'unhandled error');
      appError = new AppError('INTERNAL', 'Something went wrong on our side. Please try again.');
    }
    if (appError.options.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', String(appError.options.retryAfterSeconds));
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(appError.status).json({ error: appError.toBody() });
  };
}

function isBodyParserError(err: unknown): err is { type: string } {
  return typeof err === 'object' && err !== null && 'type' in err && typeof err.type === 'string' && 'status' in err;
}
