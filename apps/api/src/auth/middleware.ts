import type { Request, RequestHandler } from 'express';
import type { AppContext } from '../context';
import { AppError } from '../http/errors';
import { resolveSession, sessionCookieName } from './sessions';

export function requireAuth(ctx: AppContext): RequestHandler {
  const cookieName = sessionCookieName(ctx.config);
  return async (req, _res, next) => {
    const token: unknown = req.cookies?.[cookieName];
    if (typeof token !== 'string' || !token) {
      return next(new AppError('UNAUTHENTICATED', 'Please sign in to continue'));
    }
    const session = await resolveSession(ctx.db, ctx.config, token);
    if (!session) return next(new AppError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.'));
    req.auth = session;
    next();
  };
}

/** For handlers mounted behind requireAuth. */
export function authUser(req: Request) {
  if (!req.auth) throw new AppError('UNAUTHENTICATED', 'Please sign in to continue');
  return req.auth.user;
}
