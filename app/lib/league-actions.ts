'use server';

import { db } from '@/app/lib/db';
import {
  leagues,
  leagueMembers,
  participants,
  drafts,
  LEAGUE_TYPES,
  type League,
  type LeagueSettings,
  type LeagueType,
} from '@/app/lib/db/schema';
import { and, desc, eq, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { currentUser, canManageLeague } from '@/app/lib/require-auth';
import { isManagementConfigured, listSiteUsers, getSiteUser } from '@/app/lib/auth0-management';
import { DEFAULT_KNOCKOUT_SLOTS, DEFAULT_SLEEP, rosterSize } from '@/app/lib/knockout/rules';

const DEFAULT_TOTAL_ROUNDS = 7;

// Drizzle leaves columns unqualified in single-table selects, so inside a correlated subquery a bare
// "id" would bind to the subquery's own table. Name the outer column explicitly.
const LEAGUE_ID = sql.raw('"leagues"."id"');

const KNOCKOUT_DEFAULTS: Required<Omit<LeagueSettings, 'totalRounds'>> = {
  pickHours: 2,
  waiverBudget: 100,
  waiverDeadline: { dow: 3, time: '19:00', tz: 'America/Chicago' },
  rosterSlots: DEFAULT_KNOCKOUT_SLOTS,
  sleep: DEFAULT_SLEEP,
};
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

type Result<T = object> = ({ success: true } & T) | { error: string };

export type LeagueSettingsInput = {
  totalRounds?: number;
  pickHours?: number;
  waiverBudget?: number;
  waiverDeadlineDow?: number;
  waiverDeadlineTime?: string;
  sleepStart?: string;
  sleepEnd?: string;
};

function buildSettings(type: LeagueType, input: LeagueSettingsInput, base: LeagueSettings = {}): LeagueSettings | string {
  const totalRounds = input.totalRounds ?? base.totalRounds ?? DEFAULT_TOTAL_ROUNDS;
  if (!Number.isInteger(totalRounds) || totalRounds < 1 || totalRounds > 30) return 'Rounds must be a whole number from 1 to 30.';
  if (type === 'classic') return { ...base, totalRounds };

  const merged = { ...KNOCKOUT_DEFAULTS, ...base };
  const pickHours = input.pickHours ?? merged.pickHours;
  if (!(pickHours > 0 && pickHours <= 72)) return 'Pick clock must be more than 0 and at most 72 hours.';
  const waiverBudget = input.waiverBudget ?? merged.waiverBudget;
  if (!Number.isInteger(waiverBudget) || waiverBudget < 0) return 'Waiver budget must be a whole number, 0 or more.';
  const dow = input.waiverDeadlineDow ?? merged.waiverDeadline.dow;
  const time = input.waiverDeadlineTime ?? merged.waiverDeadline.time;
  if (!Number.isInteger(dow) || dow < 0 || dow > 6) return 'Waiver day must be a day of the week.';
  if (!HHMM.test(time)) return 'Waiver time must be HH:MM (24-hour).';
  const sleep = { start: input.sleepStart ?? merged.sleep.start, end: input.sleepEnd ?? merged.sleep.end };
  if (!HHMM.test(sleep.start) || !HHMM.test(sleep.end)) return 'Overnight pause times must be HH:MM (24-hour).';

  const rosterSlots = merged.rosterSlots ?? DEFAULT_KNOCKOUT_SLOTS;
  return {
    ...merged,
    rosterSlots,
    sleep,
    // one draft round per roster spot
    totalRounds: rosterSize({ rosterSlots }),
    pickHours,
    waiverBudget,
    waiverDeadline: { dow, time, tz: merged.waiverDeadline.tz },
  };
}

async function loadLeague(leagueId: number): Promise<League | null> {
  const [league] = await db.select().from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  return league ?? null;
}

/** Every league, newest season first, with member counts and the viewer's relationship to it. */
export async function getLeagues() {
  const user = await currentUser();
  const rows = await db
    .select({
      league: leagues,
      memberCount: sql<number>`(SELECT COUNT(*)::int FROM ${leagueMembers} m WHERE m.league_id = ${LEAGUE_ID})`,
      isMember: user
        ? sql<boolean>`EXISTS (SELECT 1 FROM ${leagueMembers} m JOIN ${participants} p ON p.id = m.participant_id
                               WHERE m.league_id = ${LEAGUE_ID} AND p.auth0_id = ${user.sub})`
        : sql<boolean>`false`,
    })
    .from(leagues)
    .orderBy(desc(leagues.seasonYear), desc(leagues.createdAt));

  return {
    viewer: user ? { loggedIn: true, isAdmin: user.isAdmin } : { loggedIn: false, isAdmin: false },
    leagues: rows.map((r) => ({
      ...r.league,
      memberCount: Number(r.memberCount),
      isMember: !!r.isMember,
      canManage: canManageLeague(user, r.league),
    })),
  };
}

/** One league with its members and draft summary. */
export async function getLeague(leagueId: number) {
  const user = await currentUser();
  const league = await loadLeague(leagueId);
  if (!league) return null;

  const members = await db
    .select({
      memberId: leagueMembers.id,
      participantId: participants.id,
      participantName: participants.name,
      teamName: leagueMembers.teamName,
      claimed: sql<boolean>`${participants.auth0Id} IS NOT NULL`,
      isMe: user ? sql<boolean>`${participants.auth0Id} = ${user.sub}` : sql<boolean>`false`,
      eliminatedWeek: leagueMembers.eliminatedWeek,
      waiverBudgetRemaining: leagueMembers.waiverBudgetRemaining,
      joinedAt: leagueMembers.joinedAt,
    })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(eq(leagueMembers.leagueId, leagueId))
    .orderBy(leagueMembers.joinedAt);

  const [draft] = await db
    .select({ id: drafts.id, isComplete: drafts.isComplete, currentRound: drafts.currentRound, totalRounds: drafts.totalRounds })
    .from(drafts)
    .where(eq(drafts.leagueId, leagueId))
    .orderBy(desc(drafts.createdAt))
    .limit(1);

  return {
    league,
    members: members.map((m) => ({ ...m, claimed: !!m.claimed, isMe: !!m.isMe })),
    draft: draft ?? null,
    viewer: {
      loggedIn: !!user,
      isAdmin: !!user?.isAdmin,
      canManage: canManageLeague(user, league),
      isMember: members.some((m) => !!m.isMe),
    },
  };
}

/** The league the home page shows when none is chosen: the newest league with a draft, else the newest league. */
export async function getDefaultLeagueId(): Promise<number | null> {
  const [withDraft] = await db
    .select({ id: leagues.id })
    .from(leagues)
    .where(sql`EXISTS (SELECT 1 FROM ${drafts} d WHERE d.league_id = ${LEAGUE_ID})`)
    .orderBy(desc(leagues.seasonYear), desc(leagues.createdAt))
    .limit(1);
  if (withDraft) return withDraft.id;
  const [newest] = await db.select({ id: leagues.id }).from(leagues).orderBy(desc(leagues.seasonYear), desc(leagues.createdAt)).limit(1);
  return newest?.id ?? null;
}

/** Site admins only. The creator becomes the commissioner. */
export async function createLeague(input: {
  name: string;
  seasonYear: number;
  type: LeagueType;
  settings: LeagueSettingsInput;
}): Promise<Result<{ leagueId: number }>> {
  const user = await currentUser();
  if (!user?.isAdmin) return { error: 'Only site admins can create leagues.' };

  const name = input.name?.trim();
  if (!name) return { error: 'Give the league a name.' };
  if (!Number.isInteger(input.seasonYear) || input.seasonYear < 2020 || input.seasonYear > 2100) {
    return { error: 'Season year looks wrong.' };
  }
  if (!LEAGUE_TYPES.includes(input.type)) return { error: 'Unknown league type.' };

  const settings = buildSettings(input.type, input.settings);
  if (typeof settings === 'string') return { error: settings };

  const [league] = await db
    .insert(leagues)
    .values({ name, seasonYear: input.seasonYear, type: input.type, status: 'open', commissionerAuth0Id: user.sub, settings })
    .returning({ id: leagues.id });

  revalidatePath('/leagues');
  return { success: true, leagueId: league.id };
}

/** Commissioner (or site admin), only before the draft starts. The type can't change once created. */
export async function updateLeagueSettings(
  leagueId: number,
  input: { name?: string } & LeagueSettingsInput,
): Promise<Result> {
  const user = await currentUser();
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  if (!canManageLeague(user, league)) return { error: 'Only the commissioner can change league settings.' };
  if (league.status !== 'open' && league.status !== 'locked') return { error: 'Settings are fixed once the draft starts.' };

  const settings = buildSettings(league.type, input, league.settings ?? {});
  if (typeof settings === 'string') return { error: settings };
  const name = input.name?.trim() || league.name;

  await db.update(leagues).set({ name, settings }).where(eq(leagues.id, leagueId));
  revalidatePath(`/leagues/${leagueId}`);
  return { success: true };
}

/** Open signup: any logged-in user can join an open league once. */
export async function joinLeague(leagueId: number, teamName: string): Promise<Result> {
  const user = await currentUser();
  if (!user) return { error: 'Log in to join a league.' };
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  if (league.status !== 'open') return { error: 'This league is no longer taking new teams.' };

  const name = teamName?.trim();
  if (!name) return { error: 'Give your team a name.' };
  if (name.length > 40) return { error: 'Team name is too long (40 characters max).' };

  // One participant per login (the existing "claim account" rule); create it on first join.
  let [participant] = await db.select().from(participants).where(eq(participants.auth0Id, user.sub)).limit(1);
  if (!participant) {
    [participant] = await db
      .insert(participants)
      .values({ name: user.name || user.nickname || name, email: user.email ?? null, auth0Id: user.sub })
      .returning();
  }

  const inserted = await db
    .insert(leagueMembers)
    .values({
      leagueId,
      participantId: participant.id,
      teamName: name,
      waiverBudgetRemaining: league.type === 'knockout' ? (league.settings?.waiverBudget ?? KNOCKOUT_DEFAULTS.waiverBudget) : null,
    })
    .onConflictDoNothing()
    .returning({ id: leagueMembers.id });
  if (inserted.length === 0) return { error: 'You are already in this league.' };

  revalidatePath('/leagues');
  revalidatePath(`/leagues/${leagueId}`);
  return { success: true };
}

/** Members can leave while the league is still open. */
export async function leaveLeague(leagueId: number): Promise<Result> {
  const user = await currentUser();
  if (!user) return { error: 'Log in first.' };
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  if (league.status !== 'open') return { error: 'The league is locked; ask the commissioner.' };

  await db.execute(sql`
    DELETE FROM ${leagueMembers} m USING ${participants} p
    WHERE m.participant_id = p.id AND m.league_id = ${leagueId} AND p.auth0_id = ${user.sub}`);
  revalidatePath('/leagues');
  revalidatePath(`/leagues/${leagueId}`);
  return { success: true };
}

/** Commissioner removes a team before the draft. */
export async function removeLeagueMember(leagueId: number, participantId: number): Promise<Result> {
  const user = await currentUser();
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  if (!canManageLeague(user, league)) return { error: 'Only the commissioner can remove teams.' };
  if (league.status !== 'open' && league.status !== 'locked') return { error: 'Teams are fixed once the draft starts.' };

  await db.delete(leagueMembers).where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.participantId, participantId)));
  revalidatePath(`/leagues/${leagueId}`);
  return { success: true };
}

/** Commissioner closes (or reopens) signups. Starting the draft is in draft-actions. */
export async function setLeagueOpen(leagueId: number, open: boolean): Promise<Result> {
  const user = await currentUser();
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  if (!canManageLeague(user, league)) return { error: 'Only the commissioner can lock the league.' };
  if (league.status !== 'open' && league.status !== 'locked') return { error: 'The draft has already started.' };

  await db.update(leagues).set({ status: open ? 'open' : 'locked' }).where(eq(leagues.id, leagueId));
  revalidatePath('/leagues');
  revalidatePath(`/leagues/${leagueId}`);
  return { success: true };
}

/**
 * People the commissioner can add: every Auth0 user when the Management API is configured,
 * otherwise everyone already known to this app. Members of the league are left out.
 */
export async function getAddableUsers(leagueId: number): Promise<
  | { error: string }
  | { success: true; source: 'auth0' | 'participants'; users: { auth0Id: string | null; participantId: number | null; name: string; email: string | null; lastLogin: string | null }[] }
> {
  const user = await currentUser();
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  if (!canManageLeague(user, league)) return { error: 'Only the commissioner can add teams.' };

  const memberRows = await db
    .select({ participantId: participants.id, auth0Id: participants.auth0Id })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(eq(leagueMembers.leagueId, leagueId));
  const memberAuth0 = new Set(memberRows.map((m) => m.auth0Id).filter(Boolean));
  const memberIds = new Set(memberRows.map((m) => m.participantId));

  if (isManagementConfigured()) {
    try {
      const users = await listSiteUsers();
      return {
        success: true,
        source: 'auth0',
        users: users
          .filter((u) => !memberAuth0.has(u.auth0Id))
          .map((u) => ({ auth0Id: u.auth0Id, participantId: null, name: u.name, email: u.email, lastLogin: u.lastLogin })),
      };
    } catch (error) {
      console.error('Auth0 user list failed; falling back to participants:', error);
    }
  }

  const known = await db.select().from(participants).orderBy(participants.name);
  return {
    success: true,
    source: 'participants',
    users: known
      .filter((p) => !memberIds.has(p.id))
      .map((p) => ({ auth0Id: p.auth0Id, participantId: p.id, name: p.name, email: p.email, lastLogin: null })),
  };
}

/**
 * Commissioner adds a team before the draft: a site user (by Auth0 id), an existing participant,
 * or a name only (an unclaimed participant the person can claim after logging in).
 */
export async function addLeagueMember(
  leagueId: number,
  who: { auth0Id: string } | { participantId: number } | { name: string },
  teamName: string,
): Promise<Result> {
  const user = await currentUser();
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  if (!canManageLeague(user, league)) return { error: 'Only the commissioner can add teams.' };
  if (league.status !== 'open' && league.status !== 'locked') return { error: 'Teams are fixed once the draft starts.' };

  const team = teamName?.trim();
  if (!team) return { error: 'Give the team a name.' };
  if (team.length > 40) return { error: 'Team name is too long (40 characters max).' };

  let participantId: number;
  if ('participantId' in who) {
    const [p] = await db.select({ id: participants.id }).from(participants).where(eq(participants.id, who.participantId)).limit(1);
    if (!p) return { error: 'Participant not found.' };
    participantId = p.id;
  } else if ('auth0Id' in who) {
    const [existing] = await db.select({ id: participants.id }).from(participants).where(eq(participants.auth0Id, who.auth0Id)).limit(1);
    if (existing) {
      participantId = existing.id;
    } else {
      if (!isManagementConfigured()) return { error: 'Auth0 user lookup is not configured.' };
      const siteUser = await getSiteUser(who.auth0Id);
      if (!siteUser) return { error: 'That user no longer exists in Auth0.' };
      const [created] = await db
        .insert(participants)
        .values({ name: siteUser.name, email: siteUser.email, auth0Id: siteUser.auth0Id })
        .returning({ id: participants.id });
      participantId = created.id;
    }
  } else {
    const name = who.name?.trim();
    if (!name) return { error: 'Enter the person’s name.' };
    const [created] = await db.insert(participants).values({ name }).returning({ id: participants.id });
    participantId = created.id;
  }

  const inserted = await db
    .insert(leagueMembers)
    .values({
      leagueId,
      participantId,
      teamName: team,
      waiverBudgetRemaining: league.type === 'knockout' ? (league.settings?.waiverBudget ?? KNOCKOUT_DEFAULTS.waiverBudget) : null,
    })
    .onConflictDoNothing()
    .returning({ id: leagueMembers.id });
  if (inserted.length === 0) return { error: 'That person is already in this league.' };

  revalidatePath(`/leagues/${leagueId}`);
  return { success: true };
}

/** A team's name in a league, and whether the viewer may rename it (its owner or the commissioner). */
export async function getTeamInLeague(leagueId: number, participantId: number) {
  const user = await currentUser();
  const league = await loadLeague(leagueId);
  if (!league) return null;
  const [m] = await db
    .select({ teamName: leagueMembers.teamName, ownerName: participants.name, auth0Id: participants.auth0Id })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.participantId, participantId)))
    .limit(1);
  if (!m) return null;
  return {
    leagueName: league.name,
    name: m.teamName || m.ownerName,
    ownerName: m.ownerName,
    canRename: !!user && (m.auth0Id === user.sub || canManageLeague(user, league)),
  };
}

/** Rename a team in a league: its owner, or the commissioner / a site admin. */
export async function renameTeam(leagueId: number, participantId: number, teamName: string): Promise<Result<{ name: string }>> {
  const user = await currentUser();
  if (!user) return { error: 'Log in first.' };
  const league = await loadLeague(leagueId);
  if (!league) return { error: 'League not found.' };
  const name = teamName?.trim();
  if (!name) return { error: 'Give your team a name.' };
  if (name.length > 40) return { error: 'Team name is too long (40 characters max).' };

  const [m] = await db
    .select({ id: leagueMembers.id, auth0Id: participants.auth0Id })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.participantId, participantId)))
    .limit(1);
  if (!m) return { error: 'That team is not in this league.' };
  if (m.auth0Id !== user.sub && !canManageLeague(user, league)) return { error: 'You can only rename your own team.' };

  await db.update(leagueMembers).set({ teamName: name }).where(eq(leagueMembers.id, m.id));
  revalidatePath(`/leagues/${leagueId}`);
  return { success: true, name };
}
