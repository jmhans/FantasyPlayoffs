'use server';

import { db } from '@/app/lib/db';
import { rosterEntries, players, leagues } from '@/app/lib/db/schema';
import { getOrCreateLeagueSeason, latestLeagueForParticipant } from '@/app/lib/league-season';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { auth0 } from '@/app/lib/auth0';
import { isAdmin } from '@/app/lib/auth-utils';

export async function addPlayerToRoster(participantId: number, playerId: number, leagueId?: number) {
  try {
    // Check if user is admin
    const session = await auth0.getSession();
    if (!session?.user || !isAdmin(session.user)) {
      return { error: 'Unauthorized: Admin access required' };
    }

    // The roster belongs to a league: the one given, else the participant's newest league
    const league = leagueId
      ? (await db.select({ id: leagues.id, seasonYear: leagues.seasonYear }).from(leagues).where(eq(leagues.id, leagueId)).limit(1))[0]
      : await latestLeagueForParticipant(participantId);
    if (!league) {
      return { error: 'This participant is not in a league yet' };
    }
    const seasonId = await getOrCreateLeagueSeason(participantId, league.id, league.seasonYear);
    
    // Get player details
    const player = await db
      .select()
      .from(players)
      .where(eq(players.id, playerId))
      .limit(1);
    
    if (player.length === 0) {
      return { error: 'Player not found' };
    }
    
    const playerData = player[0];
    
    // Add to roster
    await db.insert(rosterEntries).values({
      participantId,
      seasonId,
      playerId,
      playerName: playerData.name,
      position: playerData.position,
      team: playerData.team,
    });
    
    revalidatePath(`/roster/${participantId}`);
    return { success: true };
  } catch (error) {
    console.error('Error adding player to roster:', error);
    return { error: 'Failed to add player to roster' };
  }
}

export async function removePlayerFromRoster(rosterEntryId: number, participantId: number) {
  try {
    // Check if user is admin
    const session = await auth0.getSession();
    if (!session?.user || !isAdmin(session.user)) {
      return { error: 'Unauthorized: Admin access required' };
    }

    await db.delete(rosterEntries).where(eq(rosterEntries.id, rosterEntryId));
    
    revalidatePath(`/roster/${participantId}`);
    return { success: true };
  } catch (error) {
    console.error('Error removing player from roster:', error);
    return { error: 'Failed to remove player from roster' };
  }
}
