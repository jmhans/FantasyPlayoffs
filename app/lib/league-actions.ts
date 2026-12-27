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

const DEFAULT_TOTAL_ROUNDS = 7;

// Drizzle leaves columns unqualified in single-table selects, so inside a correlated subquery a bare
// "id" would bind to the subquery's own table. Name the outer column explicitly.
const LEAGUE_ID = sql.raw('"leagues"."id"');

const KNOCKOUT_DEFAULTS: Required<Omit<LeagueSettings, 'totalRounds'>> = {
  pickHours: 2,
  waiverBudget: 100,
  waiverDeadline: { dow: 3, time: '19:00', tz: 'America/Chicago' },
  rosterSlots: null,
};

type Result<T = object> = ({ success: true } & T) | { error: string };

export type LeagueSettingsInput = {
  totalRounds?: number;
  pickHours?: number;
  waiverBudget?: number;
  waiverDeadlineDow?: number;
  waiverDeadlineTime?: string;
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
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return 'Waiver time must be HH:MM (24-hour).';

  return {
    ...merged,
    totalRounds,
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
