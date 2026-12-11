import path from 'node:path';
import { z } from 'zod';

/**
 * All configuration comes from environment variables, validated once at boot.
 * A misconfigured deployment fails fast with a readable message instead of
 * misbehaving later.
 */

const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0', 'yes', 'no'])
    .optional()
    .transform((v) => (v === undefined ? fallback : ['true', '1', 'yes'].includes(v)));

const int = (fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProd = nodeEnv === 'production';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: int(4000, 1, 65535),
  /** "::" listens on IPv4 and IPv6, which Railway's private network needs. */
  HOST: z.string().default('::'),
  /** api = HTTP only, worker = ingestion jobs only, all = both in one process. */
  PROCESS_ROLE: z.enum(['all', 'api', 'worker']).default('all'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string({ error: 'DATABASE_URL is required' }).min(1, 'DATABASE_URL is required'),
  DB_POOL_MAX: int(10, 1, 100),
  MIGRATE_ON_START: bool(true),

  /** Public origin(s) of the web app, comma separated. Used for CSRF origin checks. */
  APP_ORIGIN: z.string().default('http://localhost:3000'),
  COOKIE_SECURE: bool(isProd),
  SESSION_TTL_DAYS: int(30, 1, 365),
  /** Number of reverse proxies in front of the API (Railway edge -> web proxy -> api = 1 hop seen here). */
  TRUST_PROXY: int(1, 0, 10),

  GROQ_API_KEY: z.string().optional(),
  GROQ_BASE_URL: z.string().url().optional(),
  GROQ_CHAT_MODEL: z.string().default('openai/gpt-oss-120b'),
  GROQ_FALLBACK_MODEL: z.string().default('openai/gpt-oss-20b'),
  GROQ_UTILITY_MODEL: z.string().default('openai/gpt-oss-20b'),
  GROQ_REASONING_EFFORT: z.enum(['low', 'medium', 'high']).default('low'),
  GROQ_TIMEOUT_MS: int(45_000, 1_000, 300_000),

  /** local = on-device ONNX models; fake = deterministic vectors for tests. */
  EMBEDDINGS_PROVIDER: z.enum(['local', 'fake']).default('local'),
  EMBEDDING_MODEL: z.string().default('Xenova/bge-small-en-v1.5'),
  RERANKER_MODEL: z.string().default('Xenova/ms-marco-MiniLM-L-6-v2'),
  RERANKER_ENABLED: bool(true),
  MODELS_DIR: z.string().default(path.resolve(process.cwd(), '.models')),
  MODELS_ALLOW_DOWNLOAD: bool(true),

  WORKER_CONCURRENCY: int(2, 1, 16),
  WORKER_POLL_MS: int(1000, 100, 60_000),

  MAX_UPLOAD_MB: int(25, 1, 200),
  MAX_DOCUMENTS_PER_USER: int(100, 1, 100_000),
  MAX_STORAGE_MB_PER_USER: int(500, 1, 1_000_000),
  MAX_PDF_PAGES: int(2000, 1, 20_000),

  CHAT_RATE_LIMIT_PER_MINUTE: int(20, 1, 10_000),
  UPLOAD_RATE_LIMIT_PER_HOUR: int(120, 1, 100_000),
  SIGNUP_RATE_LIMIT_PER_HOUR: int(10, 1, 100_000),

  /** Passages handed to the model per question. Fewer = cheaper and more focused. */
  CONTEXT_CHUNKS: int(6, 1, 20),
  /** Candidates pulled from each retriever before fusion and reranking. */
  RETRIEVAL_CANDIDATES: int(30, 5, 200),
});

export type Config = z.infer<typeof schema> & {
  isProd: boolean;
  isTest: boolean;
  appOrigins: string[];
  maxUploadBytes: number;
  maxStorageBytesPerUser: number;
  embeddingDimensions: number;
};

/** Must match the vector(...) column in the schema. Changing models with a different size needs a migration. */
export const EMBEDDING_DIMENSIONS = 384;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty variable means "not set": compose's ${VAR:-} and hosting dashboards produce them.
  const set = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const parsed = schema.safeParse(set);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const c = parsed.data;
  return {
    ...c,
    isProd: c.NODE_ENV === 'production',
    isTest: c.NODE_ENV === 'test',
    appOrigins: c.APP_ORIGIN.split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean),
    maxUploadBytes: c.MAX_UPLOAD_MB * 1024 * 1024,
    maxStorageBytesPerUser: c.MAX_STORAGE_MB_PER_USER * 1024 * 1024,
    embeddingDimensions: EMBEDDING_DIMENSIONS,
  };
}
