import { NextResponse, type NextRequest } from 'next/server';

/**
 * Optimistic routing on cookie presence only. The API validates the session
 * on every call (and clears a dead cookie with its 401), so this only saves
 * a round trip; it is not an authorization check.
 *
 * /api is deliberately not matched: Proxy buffers request bodies, which
 * would cap upload sizes.
 */
const SESSION_COOKIES = ['__Host-footnote_session', 'footnote_session'];

export function proxy(request: NextRequest) {
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  const { pathname, search } = request.nextUrl;
  const isAuthPage = pathname === '/login' || pathname === '/signup';

  if (hasSession && (isAuthPage || pathname === '/')) {
    return NextResponse.redirect(new URL('/chat', request.url));
  }
  if (!hasSession && !isAuthPage && pathname !== '/') {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', pathname + search);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/login', '/signup', '/chat/:path*', '/documents/:path*', '/settings/:path*'],
};
