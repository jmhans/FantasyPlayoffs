'use server';

import { db } from './db';
import { participants, rosterEntries, weeklyScores, seasons, leagueMembers, leagues, leagueWeeks } from './db/schema';
import { knockoutScores } from './knockout/lineup';
import { and, eq, sql } from 'drizzle-orm';
import { currentUser } from './require-auth';

// Participant actions
export async function getParticipants() {
  try {
    return await db.select().from(participants).orderBy(participants.name);
  } catch (error) {
    console.error('Failed to fetch participants:', error);
    throw new Error('Failed to fetch participants');
  }
}

export async function getParticipantById(id: number) {
  try {
    const result = await db.select().from(participants).where(eq(participants.id, id));
    return result[0];
  } catch (error) {
    console.error('Failed to fetch participant:', error);
    throw new Error('Failed to fetch participant');
  }
}

// Roster actions
export async function getRosterByParticipantId(participantId: number) {
  try {
    return await db
      .select()
      .from(rosterEntries)
      .where(eq(rosterEntries.participantId, participantId));
  } catch (error) {
    console.error('Failed to fetch roster:', error);
    throw new Error('Failed to fetch roster');
  }
}

// Scoring actions
export async function getWeeklyScoresForRosterEntry(rosterEntryId: number) {
  try {
    return await db
      .select()
      .from(weeklyScores)
      .where(eq(weeklyScores.rosterEntryId, rosterEntryId))
      .orderBy(weeklyScores.week);
  } catch (error) {
    console.error('Failed to fetch weekly scores:', error);
    throw new Error('Failed to fetch weekly scores');
  }
}

// Map NFL week to playoff week (19->1, 20->2, 21->3, 22->4, 23->5)
function mapNFLWeekToPlayoffWeek(nflWeek: number): number | null {
  if (nflWeek >= 19 && nflWeek <= 23) {
    return nflWeek - 18;
  }
  return null;
}

// Get complete roster with scores for a participant
export async function getRosterWithScores(participantId: number, leagueId?: number) {
  try {
    const roster = await db
      .select({
        id: rosterEntries.id,
        playerName: rosterEntries.playerName,
        position: rosterEntries.position,
        team: rosterEntries.team,
        week: weeklyScores.week,
        points: weeklyScores.points,
      })
      .from(rosterEntries)
      .innerJoin(seasons, eq(rosterEntries.seasonId, seasons.id))
      .leftJoin(weeklyScores, eq(rosterEntries.id, weeklyScores.rosterEntryId))
      .where(
        leagueId
          ? and(eq(rosterEntries.participantId, participantId), eq(seasons.leagueId, leagueId))
          : eq(rosterEntries.participantId, participantId),
      );

    // Organize data by roster entry with weekly scores
    const rosterMap = new Map();
    
    roster.forEach((row) => {
      if (!rosterMap.has(row.id)) {
        rosterMap.set(row.id, {
          id: row.id,
          playerName: row.playerName,
          position: row.position,
          team: row.team,
          weeklyScores: {},
          totalPoints: 0,
        });
      }
      
      if (row.week !== null) {
        const entry = rosterMap.get(row.id);
        // Map NFL playoff weeks (19-22) to playoff weeks (1-4) for display
        const playoffWeek = mapNFLWeekToPlayoffWeek(row.week);
        if (playoffWeek) {
          entry.weeklyScores[playoffWeek] = row.points || 0;
          entry.totalPoints += row.points || 0;
        }
        // Note: Regular season weeks are ignored for playoff fantasy league
      }
    });

    return Array.from(rosterMap.values());
  } catch (error) {
    console.error('Failed to fetch roster with scores:', error);
    throw new Error('Failed to fetch roster with scores');
  }
}

// Knockout: starters' points per playoff week; teams still alive first, then the most recently cut
async function knockoutStandings(league: typeof leagues.$inferSelect) {
  const scores = await knockoutScores(league);
  const names = await db
    .select({ participantId: participants.id, name: participants.name, teamName: leagueMembers.teamName, auth0Id: participants.auth0Id })
    .from(leagueMembers)
    .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
    .where(eq(leagueMembers.leagueId, league.id));
  const byId = new Map(names.map((n) => [n.participantId, n]));
  // Super Bowl week decides the champion; list champions first once the season is complete
  const [finalWeek] = await db
    .select({ note: leagueWeeks.note })
    .from(leagueWeeks)
    .where(and(eq(leagueWeeks.leagueId, league.id), eq(leagueWeeks.week, 23)));
  const champions = finalWeek?.note?.startsWith('champion:') ? finalWeek.note.slice(9).split(',').map(Number) : [];
  return scores
    .map((s) => ({
      participantId: s.participantId,
      participantName: byId.get(s.participantId)?.teamName || byId.get(s.participantId)?.name || '',
      auth0Id: byId.get(s.participantId)?.auth0Id ?? null,
      eliminatedWeek: s.eliminatedWeek,
      totalPoints: s.total,
      weeks: s.weeks,
    }))
    .map((row) => ({ ...row, champion: champions.includes(row.participantId) }))
    .sort(
      (a, b) =>
        Number(b.champion) - Number(a.champion) ||
        (b.eliminatedWeek ?? 99) - (a.eliminatedWeek ?? 99) ||
        (champions.length ? (b.weeks[23] ?? 0) - (a.weeks[23] ?? 0) : 0) ||
        b.totalPoints - a.totalPoints,
    );
}

// Standings for one league: each member's playoff points (NFL weeks 19-23) from their roster in that league
export async function getStandings(leagueId: number) {
  try {
    const [league] = await db.select().from(leagues).where(eq(leagues.id, leagueId)).limit(1);
    if (league?.type === 'knockout') return knockoutStandings(league);

    const totalPoints = sql<number>`COALESCE(SUM(CASE WHEN ${weeklyScores.week} >= 19 AND ${weeklyScores.week} <= 23 THEN ${weeklyScores.points} ELSE 0 END), 0)`;
    const result = await db
      .select({
        participantId: participants.id,
        participantName: sql<string>`COALESCE(${leagueMembers.teamName}, ${participants.name})`,
        auth0Id: participants.auth0Id,
        eliminatedWeek: leagueMembers.eliminatedWeek,
        totalPoints,
      })
      .from(leagueMembers)
      .innerJoin(participants, eq(leagueMembers.participantId, participants.id))
      .leftJoin(seasons, and(eq(seasons.participantId, participants.id), eq(seasons.leagueId, leagueId)))
      .leftJoin(rosterEntries, eq(rosterEntries.seasonId, seasons.id))
      .leftJoin(weeklyScores, eq(rosterEntries.id, weeklyScores.rosterEntryId))
      .where(eq(leagueMembers.leagueId, leagueId))
      .groupBy(participants.id, participants.name, participants.auth0Id, leagueMembers.teamName, leagueMembers.eliminatedWeek)
      .orderBy(sql`${totalPoints} DESC`);

    // totalPoints comes back from the SQL aggregate as a string
    return result.map((row) => ({ ...row, totalPoints: Number(row.totalPoints) || 0 }));
  } catch (error) {
    console.error('Failed to fetch standings:', error);
    throw new Error('Failed to fetch standings');
  }
}

// The claimer is whoever is logged in; the second argument is ignored (kept for existing callers).
export async function claimParticipantAccount(participantId: number, _auth0IdFromBrowser?: string) {
  try {
    const user = await currentUser();
    if (!user) return { error: 'You must be logged in to claim an account' };
    const auth0Id = user.sub;

    // Check if this auth0Id is already claimed
    const existing = await db
      .select()
      .from(participants)
      .where(eq(participants.auth0Id, auth0Id))
      .limit(1);
    
    if (existing.length > 0) {
      return { error: 'You have already claimed an account' };
    }
    
    // Check if the participant exists and is unclaimed
    const participant = await db
      .select()
      .from(participants)
      .where(eq(participants.id, participantId))
      .limit(1);
    
    if (participant.length === 0) {
      return { error: 'Participant not found' };
    }
    
    if (participant[0].auth0Id) {
      return { error: 'This participant has already been claimed' };
    }
    
    // Claim the account
    await db
      .update(participants)
      .set({ auth0Id })
      .where(eq(participants.id, participantId));
    
    return { success: true };
  } catch (error) {
    console.error('Failed to claim participant account:', error);
    return { error: 'Failed to claim account' };
  }
}

export async function getParticipantsByAuth0Id(auth0Id: string) {
  try {
    const userParticipants = await db
      .select({
        id: participants.id,
        name: participants.name,
      })
      .from(participants)
      .where(eq(participants.auth0Id, auth0Id));
    
    return userParticipants;
  } catch (error) {
    console.error('Failed to get participants by auth0Id:', error);
    return [];
  }
}
