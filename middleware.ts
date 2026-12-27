import type { NextRequest } from 'next/server';
import { auth0 } from './app/lib/auth0';

// Auth0 v4 serves /auth/login, /auth/logout, /auth/callback and /auth/profile from here
// and keeps the session cookie rolling.
export async function middleware(request: NextRequest) {
  return await auth0.middleware(request);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)'],
};
