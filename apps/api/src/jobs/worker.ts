import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { AppContext } from '../context';
import { AiError } from '../ai/types';
import { ingestVersion, markVersionFailed } from '../ingestion/pipeline';
import { UnprocessableDocumentError } from '../ingestion/types';
import { setSummary, summarizeVersion } from '../documents/summary';
import { purgeExpiredSessions } from '../auth/sessions';
import { claimJob, completeJob, extendLease, failJob, type ClaimedJob } from './queue';

const LEASE_MS = 2 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const GENERIC_FAILURE = 'Processing failed unexpectedly. Try again, or upload the file again.';

/** Run one job to completion, recording success, retry or permanent failure. */
export async function runJob(ctx: AppContext, job: ClaimedJob, workerId: string): Promise<void> {
  const log = ctx.logger.child({ jobId: job.id, type: job.type, versionId: job.versionId, attempt: job.attempts });
  const heartbeat = setInterval(() => {
    extendLease(ctx.db, job.id, workerId, LEASE_MS).catch((err) => log.warn({ err }, 'lease extension failed'));
  }, LEASE_MS / 4);
  const started = Date.now();
  try {
    if (job.type === 'ingest') await ingestVersion(ctx, job.versionId);
    else await summarizeVersion(ctx, job.versionId);
    await completeJob(ctx.db, job.id);
    log.info({ ms: Date.now() - started }, 'job done');
  } catch (err) {
    const permanent =
      err instanceof UnprocessableDocumentError || (err instanceof AiError && err.kind === 'bad_request');
    const retryInSeconds =
      err instanceof AiError && err.kind === 'rate_limited' ? (err.retryAfterSeconds ?? 30) : undefined;
    const retrying = await failJob(ctx.db, job, err instanceof Error ? err.message : String(err), {
      permanent,
      retryInSeconds,
    });
    if (permanent) log.info({ reason: (err as Error).message }, 'job rejected document');
    else log.warn({ err, retrying }, 'job failed');
    if (!retrying) {
      if (job.type === 'ingest') {
        await markVersionFailed(
          ctx,
          job.versionId,
          err instanceof UnprocessableDocumentError ? err.message : GENERIC_FAILURE,
        );
      } else {
        await setSummary(ctx, job.versionId, { summaryStatus: 'failed' });
      }
    }
  } finally {
    clearInterval(heartbeat);
  }
}

/** Process due jobs until none are left (used by tests and one-off scripts). */
export async function drainJobs(ctx: AppContext, workerId = 'drain'): Promise<number> {
  let n = 0;
  for (;;) {
    const job = await claimJob(ctx.db, workerId, LEASE_MS);
    if (!job) return n;
    await runJob(ctx, job, workerId);
    n++;
  }
}

export interface WorkerHandle {
  stop(): Promise<void>;
}

/**
 * Background worker: N concurrent loops claiming jobs from Postgres. Safe to
 * run in several processes or replicas at once. On shutdown it stops claiming
 * and gives in-flight jobs a grace period; anything unfinished is re-claimed
 * after its lease expires, and ingestion is idempotent.
 */
export function startWorker(ctx: AppContext): WorkerHandle {
  const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  let stopping = false;
  const log = ctx.logger.child({ workerId });

  const loop = async () => {
    while (!stopping) {
      let job: ClaimedJob | null;
      try {
        job = await claimJob(ctx.db, workerId, LEASE_MS);
      } catch (err) {
        log.error({ err }, 'could not claim job');
        await sleep(ctx.config.WORKER_POLL_MS * 5);
        continue;
      }
      if (!job) {
        await sleep(ctx.config.WORKER_POLL_MS);
        continue;
      }
      await runJob(ctx, job, workerId);
    }
  };

  const loops = Array.from({ length: ctx.config.WORKER_CONCURRENCY }, () => loop());
  const maintenance = setInterval(
    () => {
      purgeExpiredSessions(ctx.db).catch((err) => log.warn({ err }, 'session purge failed'));
    },
    60 * 60 * 1000,
  );
  log.info({ concurrency: ctx.config.WORKER_CONCURRENCY }, 'worker started');

  return {
    async stop() {
      stopping = true;
      clearInterval(maintenance);
      await Promise.race([Promise.allSettled(loops), sleep(10_000)]);
      log.info('worker stopped');
    },
  };
}
