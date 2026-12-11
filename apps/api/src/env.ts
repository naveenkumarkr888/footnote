import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Local development convenience: load the repo-root .env file if present.
 * Never overrides variables already set by the environment (Railway, Docker, CI).
 * Import this module before anything reads process.env.
 */
if (process.env.NODE_ENV !== 'production') {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(process.cwd(), '.env'), path.resolve(here, '../../../.env')];
  const envFile = candidates.find((p) => existsSync(p));
  if (envFile) process.loadEnvFile(envFile);
}
