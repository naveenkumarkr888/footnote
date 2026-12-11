import { NextResponse, type NextRequest } from 'next/server';

/**
 * Optimistic routing on cookie presence only. The API validates the session
 * on every call (and clears a dead cookie with its 401), so this only saves
 * a round trip; it is not an authorization check. App pages are static
 * shells: all user data comes from the API.
 */
const SESSION_COOKIES = ['__Host-footnote_session', 'footnote_session'];
const APP_PAGES = /^\/(?:chat|documents|settings)(?:\/|$)/;

export function proxy(request: NextRequest) {
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  const { pathname, search } = request.nextUrl;
  const isAuthPage = pathname === '/login' || pathname === '/signup';

  if (hasSession && (isAuthPage || pathname === '/')) {
    return NextResponse.redirect(new URL('/chat', request.url));
  }
  if (!hasSession && APP_PAGES.test(pathname)) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', pathname + search);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    {
      // Pages only. /api is excluded because Proxy buffers request bodies, which would cap upload sizes.
      source: '/((?!api|_next/static|_next/image|favicon.ico|icon.svg).*)',
      // Prefetches skip the redirects: a redirected prefetch makes the router ask the
      // wrong page for its segments (404s). Real navigations are still redirected.
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
