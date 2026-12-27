'use server';

import { db } from '@/app/lib/db';
import { leagues, leagueMembers, leagueWeeks, participants, players, transactions, waiverClaims, waiverPlayers } from '@/app/lib/db/schema';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { currentUser, canManageLeague } from '@/app/lib/require-auth';
import { addFreeAgent, availablePlayers, cancelClaim, dropPlayer, submitClaim } from '@/app/lib/knockout/waivers';
import { resolveTieCut } from '@/app/lib/knockout/season';
import { teamRoster } from '@/app/lib/knockout/lineup';
import { rosterSize, WEEK_LABEL } from '@/app/lib/knockout/rules';

async function knockoutLeague(leagueId: number) {
  const [league] = await db.select().from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  return league && league.type === 'knockout' ? league : null;
}

/** The viewer's team in a league (or null). */
async function myTeam(leagueId: number) {
  const user = await currentUser();
  if (!user) return { user: null, team: null };
  const [team] = await db
    .select({ participantId: leagueMembers.participantId, eliminatedWeek: leagueMembers.eliminatedWeek, budget: leagueMembers.waiverBudgetRemaining })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(participants.auth0Id, user.sub)))
    .limit(1);
  return { user, team: team ?? null };
}

/** Free agents and waiver players, plus the viewer's roster and budget for making moves. */
export async function getPlayerMarket(leagueId: number) {
  const league = await knockoutLeague(leagueId);
  if (!league) return { error: 'Knockout league not found' as const };
  const { team } = await myTeam(leagueId);
  const available = await availablePlayers(league, team?.participantId ?? null);
  const roster = team ? await teamRoster(leagueId, team.participantId) : [];
  return {
    league: { id: league.id, name: league.name, status: league.status },
    me: team
      ? { participantId: team.participantId, alive: team.eliminatedWeek === null, budget: team.budget ?? 0, roster, rosterMax: rosterSize(league.settings) }
      : null,
    available,
  };
}

type Guarded =
  | { error: string }
  | { league: typeof leagues.$inferSelect; team: NonNullable<Awaited<ReturnType<typeof myTeam>>['team']> };

async function guard(leagueId: number): Promise<Guarded> {
  const league = await knockoutLeague(leagueId);
  if (!league) return { error: 'Knockout league not found' };
  if (league.status !== 'in_season') return { error: 'Roster moves open once the draft is complete' };
  const { team } = await myTeam(leagueId);
  if (!team) return { error: 'You are not in this league' };
  return { league, team };
}

export async function placeWaiverClaim(leagueId: number, waiverPlayerId: number, bid: number, dropPlayerId: number | null) {
  const g = await guard(leagueId);
  if ('error' in g) return { error: g.error };
  return submitClaim(g.league, g.team.participantId, waiverPlayerId, bid, dropPlayerId);
}

export async function withdrawWaiverClaim(leagueId: number, waiverPlayerId: number) {
  const g = await guard(leagueId);
  if ('error' in g) return { error: g.error };
  return cancelClaim(g.league, g.team.participantId, waiverPlayerId);
}

export async function addFreeAgentPlayer(leagueId: number, playerId: number, dropPlayerId: number | null) {
  const g = await guard(leagueId);
  if ('error' in g) return { error: g.error };
  return addFreeAgent(g.league, g.team.participantId, playerId, dropPlayerId);
}

export async function dropRosterPlayer(leagueId: number, playerId: number) {
  const g = await guard(leagueId);
  if ('error' in g) return { error: g.error };
  return dropPlayer(g.league, g.team.participantId, playerId);
}

/** League activity: weekly cuts and completed roster moves. Sealed bids stay hidden until processed. */
export async function getLeagueActivity(leagueId: number) {
  const league = await knockoutLeague(leagueId);
  if (!league) return { weeks: [], moves: [], canManage: false };
  const user = await currentUser();
  const added = alias(players, 'added');
  const dropped = alias(players, 'dropped');

  const weeks = await db.select().from(leagueWeeks).where(eq(leagueWeeks.leagueId, leagueId)).orderBy(leagueWeeks.week);
  const listed = (note: string | null, prefix: string) => (note?.startsWith(prefix) ? note.slice(prefix.length).split(',').map(Number) : []);
  const ids = [...new Set(weeks.flatMap((w) => [...(w.scores ?? []).map((s) => s.participantId), ...listed(w.note, 'tie:'), ...listed(w.note, 'champion:')]))];
  const names = ids.length
    ? await db
        .select({ id: participants.id, name: participants.name, teamName: leagueMembers.teamName })
        .from(participants)
        .leftJoin(leagueMembers, and(eq(leagueMembers.participantId, participants.id), eq(leagueMembers.leagueId, leagueId)))
        .where(inArray(participants.id, ids))
    : [];
  const nameOf = new Map(names.map((n) => [n.id, n.teamName || n.name]));

  const moves = await db
    .select({
      id: transactions.id,
      kind: transactions.kind,
      bid: transactions.bid,
      note: transactions.note,
      createdAt: transactions.createdAt,
      team: leagueMembers.teamName,
      participant: participants.name,
      added: added.name,
      dropped: dropped.name,
    })
    .from(transactions)
    .leftJoin(participants, eq(transactions.participantId, participants.id))
    .leftJoin(leagueMembers, and(eq(leagueMembers.participantId, transactions.participantId), eq(leagueMembers.leagueId, leagueId)))
    .leftJoin(added, eq(transactions.playerId, added.id))
    .leftJoin(dropped, eq(transactions.dropPlayerId, dropped.id))
    .where(eq(transactions.leagueId, leagueId))
    .orderBy(desc(transactions.createdAt))
    .limit(50);

  return {
    canManage: canManageLeague(user, league),
    weeks: weeks.map((w) => ({
      week: w.week,
      label: WEEK_LABEL[w.week] ?? `Week ${w.week}`,
      eliminated: w.eliminatedParticipantId ? nameOf.get(w.eliminatedParticipantId) ?? '?' : null,
      tiedTeams: listed(w.note, 'tie:').map((id) => ({ participantId: id, name: nameOf.get(id) ?? '?' })),
      champions: listed(w.note, 'champion:').map((id) => nameOf.get(id) ?? '?'),
      scores: (w.scores ?? []).map((s) => ({ ...s, name: nameOf.get(s.participantId) ?? '?' })).sort((a, b) => b.points - a.points),
    })),
    moves: moves.map((m) => ({ ...m, team: m.team || m.participant })),
  };
}

/** Commissioner: break a tie the rules couldn't settle. */
export async function breakTie(leagueId: number, week: number, participantId: number) {
  const league = await knockoutLeague(leagueId);
  if (!league) return { error: 'Knockout league not found' };
  if (!canManageLeague(await currentUser(), league)) return { error: 'Only the commissioner can break a tie' };
  return resolveTieCut(league, week, participantId);
}

/** The viewer's settled claims (won / lost / invalid), so they can see what happened to their bids. */
export async function getMyClaimResults(leagueId: number) {
  const { team } = await myTeam(leagueId);
  if (!team) return [];
  return db
    .select({ id: waiverClaims.id, status: waiverClaims.status, bid: waiverClaims.bid, note: waiverClaims.note, processedAt: waiverClaims.processedAt, player: players.name })
    .from(waiverClaims)
    .innerJoin(waiverPlayers, eq(waiverClaims.waiverPlayerId, waiverPlayers.id))
    .innerJoin(players, eq(waiverPlayers.playerId, players.id))
    .where(and(eq(waiverClaims.leagueId, leagueId), eq(waiverClaims.participantId, team.participantId)))
    .orderBy(desc(waiverClaims.createdAt))
    .limit(20);
}
