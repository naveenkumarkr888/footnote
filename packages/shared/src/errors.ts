/**
 * Every API error has the same JSON shape so the web app can show a useful
 * message without guessing. `code` is stable and machine-readable; `message`
 * is safe to show to the user.
 */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'DOCUMENT_EXISTS',
  'DUPLICATE_FILE',
  'UNSUPPORTED_FILE',
  'FILE_TOO_LARGE',
  'QUOTA_EXCEEDED',
  'RATE_LIMITED',
  'AI_UNAVAILABLE',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  /** Present for RATE_LIMITED / AI_UNAVAILABLE when the server knows when to retry. */
  retryAfterSeconds?: number;
  /** Extra structured context, e.g. the conflicting document for DOCUMENT_EXISTS. */
  details?: Record<string, unknown>;
}

export interface ApiErrorResponse {
  error: ApiErrorBody;
}
