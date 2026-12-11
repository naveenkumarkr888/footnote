import { sql } from 'drizzle-orm';
import type { Db, Tx } from './client';

export const TENANT_ROLE = 'footnote_tenant';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run `fn` in a transaction scoped to one user.
 *
 * Inside, Postgres row-level security only exposes rows owned by `userId`, and
 * the connection runs as a role that cannot read users or sessions at all.
 * Queries should still filter by user_id explicitly (clear intent, better plans);
 * RLS is the safety net that makes a forgotten filter fail closed.
 *
 * Keep these transactions short: never hold one open across an LLM call.
 */
export async function withTenant<T>(db: Db, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(userId)) throw new Error('withTenant: invalid user id');
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    await tx.execute(sql.raw(`set local role ${TENANT_ROLE}`));
    return fn(tx);
  });
}
