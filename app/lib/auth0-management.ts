/**
 * Read-only access to the Auth0 user list (Management API), so a commissioner can add any site user
 * to a league. Needs a Machine-to-Machine application authorized for the Auth0 Management API with
 * only the read:users scope:
 *   AUTH0_MGMT_CLIENT_ID, AUTH0_MGMT_CLIENT_SECRET
 * Without them, isManagementConfigured() is false and callers fall back to known participants.
 */

export type SiteUser = {
  auth0Id: string;
  name: string;
  email: string | null;
  picture: string | null;
  lastLogin: string | null;
};

const domain = () =>
  process.env.AUTH0_DOMAIN || process.env.AUTH0_ISSUER_BASE_URL?.replace(/^https?:\/\//, '').replace(/\/$/, '');

export function isManagementConfigured() {
  return !!(domain() && process.env.AUTH0_MGMT_CLIENT_ID && process.env.AUTH0_MGMT_CLIENT_SECRET);
}

let token: { value: string; expiresAt: number } | null = null;

async function managementToken(): Promise<string> {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  const res = await fetch(`https://${domain()}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: process.env.AUTH0_MGMT_CLIENT_ID,
      client_secret: process.env.AUTH0_MGMT_CLIENT_SECRET,
      audience: `https://${domain()}/api/v2/`,
    }),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Auth0 token request failed: ${res.status}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return token.value;
}

type Auth0User = { user_id: string; name?: string; nickname?: string; email?: string; picture?: string; last_login?: string };

function toSiteUser(u: Auth0User): SiteUser {
  return {
    auth0Id: u.user_id,
    name: u.name && u.name !== u.email ? u.name : u.nickname || u.name || u.email || u.user_id,
    email: u.email ?? null,
    picture: u.picture ?? null,
    lastLogin: u.last_login ?? null,
  };
}

let cache: { users: SiteUser[]; at: number } | null = null;

/** Every Auth0 user (most recent login first), cached for 5 minutes. The user base is small. */
export async function listSiteUsers(): Promise<SiteUser[]> {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.users;
  const access = await managementToken();
  const users: SiteUser[] = [];
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({
      per_page: '100',
      page: String(page),
      sort: 'last_login:-1',
      fields: 'user_id,name,nickname,email,picture,last_login',
      include_fields: 'true',
    });
    const res = await fetch(`https://${domain()}/api/v2/users?${params}`, {
      headers: { authorization: `Bearer ${access}` },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`Auth0 user list failed: ${res.status}`);
    const batch = (await res.json()) as Auth0User[];
    users.push(...batch.map(toSiteUser));
    if (batch.length < 100) break;
  }
  cache = { users, at: Date.now() };
  return users;
}

/** One Auth0 user by id (so the server never trusts a name or email sent from the browser). */
export async function getSiteUser(auth0Id: string): Promise<SiteUser | null> {
  const access = await managementToken();
  const res = await fetch(`https://${domain()}/api/v2/users/${encodeURIComponent(auth0Id)}`, {
    headers: { authorization: `Bearer ${access}` },
    cache: 'no-store',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Auth0 user lookup failed: ${res.status}`);
  return toSiteUser((await res.json()) as Auth0User);
}
