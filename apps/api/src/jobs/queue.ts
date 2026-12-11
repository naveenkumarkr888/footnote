import { sql } from 'drizzle-orm';
import type { Queryable } from '../db/client';
import { jobs } from '../db/schema';

export type JobType = 'ingest' | 'summarize';

export interface ClaimedJob {
  id: number;
  userId: string;
  versionId: string;
  type: JobType;
  attempts: number;
  maxAttempts: number;
}

export async function enqueueJob(
  db: Queryable,
  job: { userId: string; versionId: string; type: JobType; maxAttempts?: number; runAt?: Date },
): Promise<void> {
  await db.insert(jobs).values({
    userId: job.userId,
    versionId: job.versionId,
    type: job.type,
    maxAttempts: job.maxAttempts ?? (job.type === 'summarize' ? 8 : 4),
    runAt: job.runAt ?? new Date(),
  });
}

/**
 * Claim the next due job. FOR UPDATE SKIP LOCKED lets any number of workers
 * poll concurrently without double-claiming. A job whose lease expired (its
 * worker crashed or was redeployed mid-job) becomes claimable again.
 */
export async function claimJob(db: Queryable, workerId: string, leaseMs: number): Promise<ClaimedJob | null> {
  const result = await db.execute<{
    id: string | number;
    user_id: string;
    version_id: string;
    type: JobType;
    attempts: number;
    max_attempts: number;
  }>(sql`
    update jobs
       set status = 'running',
           locked_by = ${workerId},
           lease_expires_at = now() + (${leaseMs} * interval '1 millisecond'),
           attempts = attempts + 1,
           updated_at = now()
     where id = (
       select id from jobs
        where (status = 'queued' and run_at <= now())
           or (status = 'running' and lease_expires_at < now())
        order by run_at
        for update skip locked
        limit 1
     )
    returning id, user_id, version_id, type, attempts, max_attempts`);
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: row.user_id,
    versionId: row.version_id,
    type: row.type,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  };
}

export async function extendLease(db: Queryable, jobId: number, workerId: string, leaseMs: number): Promise<void> {
  await db.execute(sql`
    update jobs set lease_expires_at = now() + (${leaseMs} * interval '1 millisecond'), updated_at = now()
     where id = ${jobId} and locked_by = ${workerId} and status = 'running'`);
}

/** Finished jobs are deleted: the version row is the durable record of the outcome. */
export async function completeJob(db: Queryable, jobId: number): Promise<void> {
  await db.execute(sql`delete from jobs where id = ${jobId}`);
}

/** Returns true when the job will be retried, false when it has permanently failed. */
export async function failJob(
  db: Queryable,
  job: ClaimedJob,
  error: string,
  opts: { permanent?: boolean; retryInSeconds?: number } = {},
): Promise<boolean> {
  const retry = !opts.permanent && job.attempts < job.maxAttempts;
  if (retry) {
    const backoff = opts.retryInSeconds ?? Math.min(30 * 2 ** (job.attempts - 1), 900);
    const jitter = Math.random() * Math.min(10, backoff * 0.2);
    await db.execute(sql`
      update jobs
         set status = 'queued', locked_by = null, lease_expires_at = null,
             run_at = now() + (${Math.round((backoff + jitter) * 1000)} * interval '1 millisecond'),
             last_error = ${error.slice(0, 2000)}, updated_at = now()
       where id = ${job.id}`);
  } else {
    await db.execute(sql`
      update jobs set status = 'failed', locked_by = null, lease_expires_at = null,
             last_error = ${error.slice(0, 2000)}, updated_at = now()
       where id = ${job.id}`);
  }
  return retry;
}
