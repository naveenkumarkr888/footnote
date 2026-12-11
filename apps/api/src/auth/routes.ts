import { Router } from 'express';
import { eq } from 'drizzle-orm';
import {
  deleteAccountSchema,
  loginSchema,
  signupSchema,
  type MeResponse,
  type UserDTO,
} from '@footnote/shared';
import type { AppContext } from '../context';
import { users } from '../db/schema';
import { AppError } from '../http/errors';
import { limiter } from '../http/middleware';
import { validate } from '../http/validate';
import { isUniqueViolation } from '../lib/pg-errors';
import { getUsage } from '../documents/usage';
import type { AuthUser } from '../types/express';
import { authUser, requireAuth } from './middleware';
import { hashPassword, passwordProblem, verifyAgainstDummy, verifyPassword } from './passwords';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  hashToken,
  sessionCookieName,
  setSessionCookie,
} from './sessions';

export function toUserDTO(user: AuthUser): UserDTO {
  return { id: user.id, email: user.email, name: user.name, createdAt: user.createdAt.toISOString() };
}

export function authRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = requireAuth(ctx);

  const signupLimit = limiter({
    keyPrefix: 'signup',
    windowMs: 60 * 60 * 1000,
    limit: ctx.config.SIGNUP_RATE_LIMIT_PER_HOUR,
    message: 'Too many sign-up attempts from this network. Please try again later.',
  });
  const loginLimit = limiter({
    keyPrefix: 'login',
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    message: 'Too many failed sign-in attempts. Please wait 15 minutes and try again.',
  });

  router.post('/signup', signupLimit, async (req, res) => {
    const input = validate(signupSchema, req.body);
    const problem = passwordProblem(input.password, input.email);
    if (problem) {
      throw new AppError('VALIDATION_ERROR', problem, { details: { fields: { password: problem } } });
    }
    const passwordHash = await hashPassword(input.password);
    let created;
    try {
      [created] = await ctx.db
        .insert(users)
        .values({ email: input.email, passwordHash, name: input.name || null })
        .returning();
    } catch (err) {
      if (isUniqueViolation(err)) {
        const message = 'An account with this email already exists. Try signing in instead.';
        throw new AppError('CONFLICT', message, { details: { fields: { email: message } } });
      }
      throw err;
    }
    if (!created) throw new Error('user insert returned nothing');
    const { token } = await createSession(ctx.db, ctx.config, created.id, req.get('user-agent'));
    setSessionCookie(res, ctx.config, token);
    ctx.logger.info({ userId: created.id }, 'user signed up');
    res.status(201).json({ user: toUserDTO(created) });
  });

  router.post('/login', loginLimit, async (req, res) => {
    const input = validate(loginSchema, req.body);
    const [user] = await ctx.db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (!user) {
      await verifyAgainstDummy(input.password);
      throw new AppError('UNAUTHENTICATED', 'Incorrect email or password');
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) {
      throw new AppError('UNAUTHENTICATED', 'Incorrect email or password');
    }
    const { token } = await createSession(ctx.db, ctx.config, user.id, req.get('user-agent'));
    setSessionCookie(res, ctx.config, token);
    res.json({ user: toUserDTO(user) });
  });

  router.post('/logout', async (req, res) => {
    // Revoke server-side, then clear the cookie (works even if the session already expired).
    const token: unknown = req.cookies?.[sessionCookieName(ctx.config)];
    if (typeof token === 'string' && token) await deleteSession(ctx.db, hashToken(token));
    clearSessionCookie(res, ctx.config);
    res.status(204).end();
  });

  router.get('/me', auth, async (req, res) => {
    const user = authUser(req);
    const body: MeResponse = { user: toUserDTO(user), usage: await getUsage(ctx, user.id) };
    res.json(body);
  });

  /** Permanently deletes the account and, via ON DELETE CASCADE, every document, chunk, file and chat. */
  router.post('/delete-account', auth, async (req, res) => {
    const input = validate(deleteAccountSchema, req.body);
    const user = authUser(req);
    const [row] = await ctx.db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (!row || !(await verifyPassword(row.passwordHash, input.password))) {
      const message = 'Incorrect password';
      throw new AppError('VALIDATION_ERROR', message, { details: { fields: { password: message } } });
    }
    await ctx.db.delete(users).where(eq(users.id, user.id));
    clearSessionCookie(res, ctx.config);
    ctx.logger.info({ userId: user.id }, 'account deleted');
    res.status(204).end();
  });

  return router;
}
