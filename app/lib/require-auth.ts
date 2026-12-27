import { getSession } from '@auth0/nextjs-auth0';
import { isAdmin } from '@/app/lib/auth-utils';
import type { League } from '@/app/lib/db/schema';

export type SessionUser = { sub: string; name?: string; nickname?: string; email?: string; isAdmin: boolean };

/** The logged-in user, checked on the server (never trust ids sent from the browser). */
export async function currentUser(): Promise<SessionUser | null> {
  const session = await getSession();
  const user = session?.user;
  if (!user?.sub) return null;
  return {
    sub: user.sub as string,
    name: user.name as string | undefined,
    nickname: user.nickname as string | undefined,
    email: user.email as string | undefined,
    isAdmin: isAdmin(user),
  };
}

/** Site admins can manage every league; the commissioner can manage their own. */
export function canManageLeague(user: SessionUser | null, league: Pick<League, 'commissionerAuth0Id'>): boolean {
  if (!user) return false;
  return user.isAdmin || (!!league.commissionerAuth0Id && league.commissionerAuth0Id === user.sub);
}
