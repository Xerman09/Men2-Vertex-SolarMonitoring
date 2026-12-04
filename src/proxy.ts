import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { extractSessionToken, verifySessionToken } from '@/lib/session';

// The sign-in page and the auth routes are the only unauthenticated responses.
const PUBLIC_PATHS = new Set([
  '/login',
  '/api/auth/role',
  '/api/auth/register',
  '/api/auth/session',
]);

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const session = await verifySessionToken(extractSessionToken(request.cookies));

  if (PUBLIC_PATHS.has(pathname)) {
    if (pathname === '/login' && session) {
      return NextResponse.redirect(new URL('/analytics', request.url));
    }
    return NextResponse.next();
  }

  if (!session) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json(
        { success: false, error: 'Authentication required' },
        { status: 401 }
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    url.searchParams.set('redirect', pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icon.svg|icon-192.png|icon-512.png|apple-touch-icon.png|manifest.webmanifest).*)',
  ],
};
