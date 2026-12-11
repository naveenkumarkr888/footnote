import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { CookieOptions, Response } from 'express';
import type { Queryable } from '../db/client';
import { sessions, users } from '../db/schema';
import type { AuthUser } from '../types/express';
import type { Config } from '../config';

/**
 * Server-side sessions: a random 256-bit token in an HttpOnly cookie, with
 * only its SHA-256 stored in the database. Sessions can be revoked (logout,
 * account deletion) and a database leak doesn't hand out live tokens.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Extend a session at most once per hour to avoid a write on every request. */
const REFRESH_AFTER_MS = 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function sessionCookieName(config: Pick<Config, 'COOKIE_SECURE'>): string {
  // The __Host- prefix makes browsers refuse the cookie unless it's Secure, host-only and Path=/.
  return config.COOKIE_SECURE ? '__Host-footnote_session' : 'footnote_session';
}

function cookieOptions(config: Pick<Config, 'COOKIE_SECURE' | 'SESSION_TTL_DAYS'>): CookieOptions {
  return {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
    maxAge: config.SESSION_TTL_DAYS * DAY_MS,
  };
}

export async function createSession(
  db: Queryable,
  config: Pick<Config, 'SESSION_TTL_DAYS'>,
  userId: string,
  userAgent: string | undefined,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * DAY_MS);
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt,
    userAgent: userAgent?.slice(0, 300) ?? null,
  });
  return { token, expiresAt };
}

export async function resolveSession(
  db: Queryable,
  config: Pick<Config, 'SESSION_TTL_DAYS'>,
  token: string,
): Promise<{ user: AuthUser; sessionId: string } | null> {
  if (!token || token.length > 100) return null;
  const sessionId = hashToken(token);
  const now = new Date();
  const [row] = await db
    .select({
      sessionId: sessions.id,
      lastUsedAt: sessions.lastUsedAt,
      user: { id: users.id, email: users.email, name: users.name, createdAt: users.createdAt },
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, now)))
    .limit(1);
  if (!row) return null;

  if (now.getTime() - row.lastUsedAt.getTime() > REFRESH_AFTER_MS) {
    await db
      .update(sessions)
      .set({ lastUsedAt: now, expiresAt: new Date(now.getTime() + config.SESSION_TTL_DAYS * DAY_MS) })
      .where(eq(sessions.id, sessionId));
  }
  return { user: row.user, sessionId: row.sessionId };
}

export async function deleteSession(db: Queryable, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function purgeExpiredSessions(db: Queryable): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

export function setSessionCookie(
  res: Response,
  config: Pick<Config, 'COOKIE_SECURE' | 'SESSION_TTL_DAYS'>,
  token: string,
): void {
  res.cookie(sessionCookieName(config), token, cookieOptions(config));
}

export function clearSessionCookie(
  res: Response,
  config: Pick<Config, 'COOKIE_SECURE' | 'SESSION_TTL_DAYS'>,
): void {
  const { maxAge: _maxAge, ...opts } = cookieOptions(config);
  res.clearCookie(sessionCookieName(config), opts);
}
