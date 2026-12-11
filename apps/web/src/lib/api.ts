import type { ApiErrorBody, ErrorCode } from '@footnote/shared';

/** A failed API call, carrying the server's user-facing message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
    this.name = 'ApiError';
  }

  get code(): ErrorCode {
    return this.body.code;
  }

  /** Per-field validation messages, when the server sent them. */
  get fields(): Record<string, string> {
    const fields = this.body.details?.fields;
    return fields && typeof fields === 'object' ? (fields as Record<string, string>) : {};
  }
}

const FALLBACK_ERROR: ApiErrorBody = {
  code: 'INTERNAL',
  message: 'Something went wrong. Please try again.',
};

export async function toApiError(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => null)) as { error?: ApiErrorBody } | null;
  return new ApiError(res.status, data?.error ?? FALLBACK_ERROR);
}

type ApiInit = Omit<RequestInit, 'body'> & { json?: unknown; body?: BodyInit };

/** Call the API through the web app's same-origin proxy at /api. */
export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  let body = rest.body;
  if (json !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(json);
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...rest, headers, body, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiError(0, {
      code: 'INTERNAL',
      message: "Can't reach the server. Check your connection and try again.",
    });
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.name === 'AbortError') return 'Cancelled.';
  return FALLBACK_ERROR.message;
}
