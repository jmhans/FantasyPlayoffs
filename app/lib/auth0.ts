import { Auth0Client, filterDefaultIdTokenClaims } from '@auth0/nextjs-auth0/server';
import { ROLES_CLAIM } from '@/app/lib/auth-utils';

// Reads the same environment variables the v3 SDK used, so no Vercel settings change:
// AUTH0_ISSUER_BASE_URL (https://<tenant>.auth0.com) and AUTH0_BASE_URL (this app's address).
// AUTH0_DOMAIN / APP_BASE_URL, the v4 names, win when set.
const domain = process.env.AUTH0_DOMAIN || process.env.AUTH0_ISSUER_BASE_URL?.replace(/^https?:\/\//, '').replace(/\/$/, '');
const appBaseUrl = process.env.APP_BASE_URL || process.env.AUTH0_BASE_URL;

/**
 * Defining beforeSessionSaved turns off the SDK's default claim filtering, so re-apply it and keep
 * only the roles claim (admin checks need it). No API calls use the access token, so drop it and
 * the refresh token to keep the cookie small; the ID token stays (used as id_token_hint on logout).
 */
export const auth0 = new Auth0Client({
  domain,
  appBaseUrl,
  beforeSessionSaved: async (session) => {
    const claims = session.user as Record<string, unknown>;
    const user = filterDefaultIdTokenClaims(claims) as Record<string, unknown>;
    if (claims[ROLES_CLAIM]) user[ROLES_CLAIM] = claims[ROLES_CLAIM];
    const { idToken, expiresAt } = session.tokenSet;
    return {
      ...session,
      user: { ...user, sub: session.user.sub },
      tokenSet: { accessToken: '', idToken, expiresAt },
    };
  },
});
