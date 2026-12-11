import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { loadConfig, type Config } from '../../src/config';
import { createLogger } from '../../src/logger';
import { createDatabase } from '../../src/db/client';
import type { AppContext } from '../../src/context';
import { FakeEmbedder } from '../../src/ai/fake-embedder';
import type { Reranker } from '../../src/ai/types';
import { ScriptedLlm } from './scripted-llm';
import { TEST_DATABASE_URL } from './db-url';

export interface TestContext {
  ctx: AppContext;
  llm: ScriptedLlm;
  close(): Promise<void>;
}

export function createTestContext(env: Record<string, string> = {}, reranker: Reranker | null = null): TestContext {
  const config: Config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    DB_POOL_MAX: '5',
    EMBEDDINGS_PROVIDER: 'fake',
    RERANKER_ENABLED: 'false',
    COOKIE_SECURE: 'false',
    APP_ORIGIN: 'http://localhost:3000',
    GROQ_API_KEY: 'test-key',
    SIGNUP_RATE_LIMIT_PER_HOUR: '10000',
    ...env,
  });
  const logger = createLogger(config);
  const database = createDatabase(config, logger);
  const llm = new ScriptedLlm();
  const ctx: AppContext = {
    config,
    logger,
    database,
    db: database.db,
    ai: { embedder: new FakeEmbedder(), reranker, llm },
    readiness: { modelsReady: true },
  };
  return { ctx, llm, close: () => database.close() };
}

export const ORIGIN = 'http://localhost:3000';

/** Sign up a fresh user and return an agent that carries their session cookie. */
export async function signUp(app: Express, password = 'correct-horse-battery') {
  const agent = request.agent(app);
  const email = `user-${randomUUID()}@example.test`;
  const res = await agent.post('/auth/signup').set('Origin', ORIGIN).send({ email, password });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  // For tests that need a raw HTTP client (e.g. to disconnect mid-stream).
  const setCookie = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = setCookie?.[0]?.split(';')[0] ?? '';
  return { agent, email, password, cookie, user: res.body.user as { id: string; email: string } };
}
