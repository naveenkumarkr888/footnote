import type { z } from 'zod';
import { AppError } from './errors';

/** Parse untrusted input; throws a 400 with per-field messages the UI can show inline. */
export function validate<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_';
    fields[key] ??= issue.message;
  }
  const first = result.error.issues[0]?.message ?? 'Invalid request';
  throw new AppError('VALIDATION_ERROR', first, { details: { fields } });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Route params are untrusted too: a malformed id is a 404, never a database error. */
export function uuidParam(value: unknown, what = 'Resource'): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new AppError('NOT_FOUND', `${what} not found`);
  return value.toLowerCase();
}
