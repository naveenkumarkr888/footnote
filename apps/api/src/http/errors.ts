import type { ApiErrorBody, ErrorCode } from '@footnote/shared';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  DOCUMENT_EXISTS: 409,
  DUPLICATE_FILE: 409,
  UNSUPPORTED_FILE: 415,
  FILE_TOO_LARGE: 413,
  QUOTA_EXCEEDED: 403,
  RATE_LIMITED: 429,
  AI_UNAVAILABLE: 503,
  INTERNAL: 500,
};

/** An error whose message is safe to show to the user. */
export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly options: { details?: Record<string, unknown>; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.status = STATUS_BY_CODE[code];
  }

  toBody(): ApiErrorBody {
    return {
      code: this.code,
      message: this.message,
      ...(this.options.details ? { details: this.options.details } : {}),
      ...(this.options.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: this.options.retryAfterSeconds }
        : {}),
    };
  }
}

export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`);
