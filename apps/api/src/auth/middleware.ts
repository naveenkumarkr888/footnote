import type { Request, RequestHandler } from 'express';
import type { AppContext } from '../context';
import { AppError } from '../http/errors';
import { clearSessionCookie, resolveSession, sessionCookieName } from './sessions';

export function requireAuth(ctx: AppContext): RequestHandler {
  const cookieName = sessionCookieName(ctx.config);
  return async (req, res, next) => {
    const token: unknown = req.cookies?.[cookieName];
    if (typeof token !== 'string' || !token) {
      return next(new AppError('UNAUTHENTICATED', 'Please sign in to continue'));
    }
    const session = await resolveSession(ctx.db, ctx.config, token);
    if (!session) {
      // Drop the dead cookie, so the web app's optimistic redirects can't loop.
      clearSessionCookie(res, ctx.config);
      return next(new AppError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.'));
    }
    req.auth = session;
    next();
  };
}

/** For handlers mounted behind requireAuth. */
export function authUser(req: Request) {
  if (!req.auth) throw new AppError('UNAUTHENTICATED', 'Please sign in to continue');
  return req.auth.user;
}
