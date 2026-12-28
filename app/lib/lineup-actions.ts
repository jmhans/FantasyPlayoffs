'use server';

import { db } from '@/app/lib/db';
import { leagues, leagueMembers, participants } from '@/app/lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { currentUser, canManageLeague } from '@/app/lib/require-auth';
import { lineupView, setSlot } from '@/app/lib/knockout/lineup';
import { currentPlayoffWeek, ensureFreshSchedule } from '@/app/lib/knockout/schedule';
import { PLAYOFF_WEEKS, WEEK_LABEL } from '@/app/lib/knockout/rules';

async function loadKnockoutLeague(leagueId: number) {
  const [league] = await db.select().from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  return league && league.type === 'knockout' ? league : null;
}

/** A team's lineup for a week. Defaults: the viewer's own team, the current playoff week. */
export async function getLineup(leagueId: number, participantId?: number, week?: number) {
  const user = await currentUser();
  const league = await loadKnockoutLeague(leagueId);
  if (!league) return { error: 'Knockout league not found' as const };

  await ensureFreshSchedule(league.seasonYear);
  const current = await currentPlayoffWeek(league.seasonYear);

  const teams = await db
    .select({
      participantId: participants.id,
      name: participants.name,
      teamName: leagueMembers.teamName,
      auth0Id: participants.auth0Id,
      eliminatedWeek: leagueMembers.eliminatedWeek,
    })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(eq(leagueMembers.leagueId, leagueId))
    .orderBy(leagueMembers.joinedAt);

  const mine = user ? teams.find((t) => t.auth0Id === user.sub) : undefined;
  const team = teams.find((t) => t.participantId === participantId) ?? mine ?? teams[0];
  if (!team) return { error: 'This league has no teams yet' as const };
  const shownWeek = week && PLAYOFF_WEEKS.includes(week) ? week : current;

  const canManage = canManageLeague(user, league);
  const isOwner = !!user && team.auth0Id === user.sub;
  const alive = team.eliminatedWeek === null;
  const editable = league.status === 'in_season' && shownWeek === current && alive && (isOwner || canManage);
  // Only build a default lineup for the week being played, never for past or future weeks
  const view = await lineupView(league, team.participantId, shownWeek, shownWeek === current && alive && league.status === 'in_season');

  return {
    league: { id: league.id, name: league.name, status: league.status },
    team: { participantId: team.participantId, name: team.teamName || team.name, eliminatedWeek: team.eliminatedWeek, canRename: isOwner || canManage },
    teams: teams.map((t) => ({ participantId: t.participantId, name: t.teamName || t.name, eliminatedWeek: t.eliminatedWeek })),
    weeks: PLAYOFF_WEEKS.map((w) => ({ week: w, label: WEEK_LABEL[w] })),
    week: shownWeek,
    currentWeek: current,
    editable,
    isOwner,
    ...view,
  };
}

/** Move a player into a starting spot (or empty it). Owner, or the commissioner. */
export async function setLineupSlot(leagueId: number, participantId: number, week: number, slot: string, playerId: number | null) {
  const user = await currentUser();
  if (!user) return { error: 'Log in first' };
  const league = await loadKnockoutLeague(leagueId);
  if (!league) return { error: 'Knockout league not found' };
  if (league.status !== 'in_season') return { error: 'Lineups open once the draft is complete' };

  const [member] = await db
    .select({ auth0Id: participants.auth0Id, eliminatedWeek: leagueMembers.eliminatedWeek })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.participantId, participantId)))
    .limit(1);
  if (!member) return { error: 'That team is not in this league' };
  if (member.auth0Id !== user.sub && !canManageLeague(user, league)) return { error: 'You can only set your own lineup' };
  if (member.eliminatedWeek !== null) return { error: 'This team has been knocked out' };
  if (week !== (await currentPlayoffWeek(league.seasonYear))) return { error: 'Only the current week can be changed' };

  return setSlot(league, participantId, week, slot, playerId);
}
