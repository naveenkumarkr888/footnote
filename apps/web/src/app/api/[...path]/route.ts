import type { NextRequest } from 'next/server';

/**
 * Same-origin proxy to the Express API. The browser only ever talks to the
 * web app's origin, so the session cookie is first-party and the API needs
 * no public domain or CORS. Bodies stream in both directions: uploads are
 * not buffered here, and answers arrive token by token.
 *
 * The upstream URL comes from configuration, never from the request, so a
 * caller can't point this at another host.
 */

const API_URL = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'cookie',
  'origin',
  'referer',
  'sec-fetch-site',
  'user-agent',
  'x-request-id',
];

/** Hop-by-hop headers, and ones fetch() already applied (it decompresses bodies). */
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'set-cookie',
  'transfer-encoding',
]);

async function forward(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await ctx.params;
  const incoming = new URL(request.url);
  const target = new URL(`/${path.map(encodeURIComponent).join('/')}${incoming.search}`, API_URL);

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // Client details for the API's rate limits and origin checks.
  headers.set(
    'x-forwarded-host',
    request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? incoming.host,
  );
  headers.set('x-forwarded-proto', request.headers.get('x-forwarded-proto') ?? incoming.protocol.replace(':', ''));
  const forwardedFor = request.headers.get('x-forwarded-for') ?? request.headers.get('x-real-ip');
  if (forwardedFor) headers.set('x-forwarded-for', forwardedFor);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      // Stream the request body instead of buffering it (needed for uploads).
      duplex: 'half',
      redirect: 'manual',
      cache: 'no-store',
      signal: request.signal,
    } as RequestInit & { duplex: 'half' });
  } catch (err) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    console.error('API proxy: upstream unreachable', err);
    return Response.json(
      { error: { code: 'INTERNAL', message: "The server can't be reached right now. Please try again in a moment." } },
      { status: 502 },
    );
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!DROPPED_RESPONSE_HEADERS.has(key.toLowerCase())) responseHeaders.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) responseHeaders.append('set-cookie', cookie);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export const GET = forward;
export const POST = forward;
export const PATCH = forward;
export const PUT = forward;
export const DELETE = forward;
