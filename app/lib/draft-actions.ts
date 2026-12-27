'use server';

import { db } from '@/app/lib/db';
import {
  drafts,
  draftOrder,
  draftPicks,
  rosterEntries,
  participants,
  players,
  seasons,
  leagues,
  leagueMembers,
  type League,
} from '@/app/lib/db/schema';
import { eq, and, desc, inArray } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { currentUser, canManageLeague } from '@/app/lib/require-auth';
import { getOrCreateLeagueSeason } from '@/app/lib/league-season';

const HOUR_MS = 60 * 60 * 1000;

/** Knockout leagues run a slow draft: each pick gets settings.pickHours on the clock. */
function nextPickDeadline(league: League): Date | null {
  if (league.type !== 'knockout') return null;
  const hours = league.settings?.pickHours ?? 2;
  return new Date(Date.now() + hours * HOUR_MS);
}

/** Index into the draft order of whoever is on the clock (snake: odd rounds forward, even rounds back). */
function pickerIndex(currentRound: number, currentPick: number, teams: number) {
  return currentRound % 2 === 1 ? currentPick - 1 : teams - currentPick;
}

async function loadLeague(leagueId: number) {
  const [league] = await db.select().from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  return league ?? null;
}

/** Remove a league's draft and every roster entry in the league. */
async function clearLeagueDraft(leagueId: number) {
  const leagueDrafts = await db.select({ id: drafts.id }).from(drafts).where(eq(drafts.leagueId, leagueId));
  for (const d of leagueDrafts) {
    await db.delete(draftPicks).where(eq(draftPicks.draftId, d.id));
    await db.delete(draftOrder).where(eq(draftOrder.draftId, d.id));
    await db.delete(drafts).where(eq(drafts.id, d.id));
  }
  const seasonIds = (await db.select({ id: seasons.id }).from(seasons).where(eq(seasons.leagueId, leagueId))).map((s) => s.id);
  if (seasonIds.length > 0) {
    await db.delete(rosterEntries).where(inArray(rosterEntries.seasonId, seasonIds));
  }
}

/**
 * Commissioner starts (or restarts) the league's draft: random order of the league's members,
 * snake rounds. Restarting clears every pick and roster in the league.
 */
export async function createNewDraft(leagueId: number, totalRounds?: number) {
  try {
    const user = await currentUser();
    const league = await loadLeague(leagueId);
    if (!league) return { error: 'League not found' };
    if (!canManageLeague(user, league)) return { error: 'Only the commissioner can start the draft' };
    if (league.status === 'in_season' || league.status === 'complete') {
      return { error: 'The season has started; the draft can no longer be reset' };
    }

    const rounds = totalRounds ?? league.settings?.totalRounds ?? 7;
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 30) return { error: 'Rounds must be from 1 to 30' };

    const members = await db
      .select({ participantId: leagueMembers.participantId })
      .from(leagueMembers)
      .where(eq(leagueMembers.leagueId, leagueId));
    if (members.length < 2) return { error: 'A draft needs at least two teams in the league' };

    await clearLeagueDraft(leagueId);

    const [newDraft] = await db
      .insert(drafts)
      .values({
        leagueId,
        seasonYear: league.seasonYear,
        totalRounds: rounds,
        currentRound: 1,
        currentPick: 1,
        isComplete: false,
        pickDeadline: nextPickDeadline(league),
      })
      .returning();

    // Fisher–Yates shuffle for the initial order
    const order = members.map((m) => m.participantId);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    await db.insert(draftOrder).values(order.map((participantId, i) => ({ draftId: newDraft.id, participantId, pickOrder: i + 1 })));

    await db
      .update(leagues)
      .set({ status: 'drafting', settings: { ...league.settings, totalRounds: rounds } })
      .where(eq(leagues.id, leagueId));

    revalidatePath('/admin/draft');
    revalidatePath(`/leagues/${leagueId}`);
    return { success: true, draftId: newDraft.id };
  } catch (error) {
    console.error('Error creating draft:', error);
    return { error: 'Failed to create draft' };
  }
}

/** Commissioner deletes the draft and its rosters; the league goes back to locked. */
export async function deleteDraft(leagueId: number) {
  try {
    const user = await currentUser();
    const league = await loadLeague(leagueId);
    if (!league) return { error: 'League not found' };
    if (!canManageLeague(user, league)) return { error: 'Only the commissioner can delete the draft' };
    if (league.status === 'in_season' || league.status === 'complete') {
      return { error: 'The season has started; the draft can no longer be deleted' };
    }

    await clearLeagueDraft(leagueId);
    await db.update(leagues).set({ status: 'locked' }).where(eq(leagues.id, leagueId));

    revalidatePath('/admin/draft');
    revalidatePath('/draft');
    revalidatePath(`/leagues/${leagueId}`);
    return { success: true };
  } catch (error) {
    console.error('Error deleting draft:', error);
    return { error: 'Failed to delete draft' };
  }
}

export async function getCurrentDraft(leagueId: number) {
  try {
    const [draft] = await db
      .select()
      .from(drafts)
      .where(eq(drafts.leagueId, leagueId))
      .orderBy(desc(drafts.createdAt))
      .limit(1);
    if (!draft) return null;

    const league = await loadLeague(leagueId);

    // Draft order with team names (the league team name when set, else the participant's name)
    const order = await db
      .select({
        id: draftOrder.id,
        pickOrder: draftOrder.pickOrder,
        participantId: participants.id,
        participantName: participants.name,
        teamName: leagueMembers.teamName,
        auth0Id: participants.auth0Id,
      })
      .from(draftOrder)
      .innerJoin(participants, eq(draftOrder.participantId, participants.id))
      .leftJoin(leagueMembers, and(eq(leagueMembers.participantId, participants.id), eq(leagueMembers.leagueId, leagueId)))
      .where(eq(draftOrder.draftId, draft.id))
      .orderBy(draftOrder.pickOrder);

    return {
      ...draft,
      league: league ? { id: league.id, name: league.name, type: league.type } : null,
      draftOrder: order.map((o) => ({ ...o, participantName: o.teamName || o.participantName })),
    };
  } catch (error) {
    console.error('Error fetching draft:', error);
    return null;
  }
}

export async function getDraftPicks(draftId: number) {
  try {
    const [draft] = await db.select({ leagueId: drafts.leagueId }).from(drafts).where(eq(drafts.id, draftId)).limit(1);
    const picks = await db
      .select({
        id: draftPicks.id,
        round: draftPicks.round,
        pickNumber: draftPicks.pickNumber,
        playerId: draftPicks.playerId,
        participantId: draftPicks.participantId,
        participantName: participants.name,
        teamName: leagueMembers.teamName,
        playerName: players.name,
        playerPosition: players.position,
        playerTeam: players.team,
        pickedAt: draftPicks.pickedAt,
      })
      .from(draftPicks)
      .innerJoin(participants, eq(draftPicks.participantId, participants.id))
      .innerJoin(players, eq(draftPicks.playerId, players.id))
      .leftJoin(
        leagueMembers,
        and(eq(leagueMembers.participantId, participants.id), eq(leagueMembers.leagueId, draft?.leagueId ?? -1)),
      )
      .where(eq(draftPicks.draftId, draftId))
      .orderBy(draftPicks.pickNumber);

    return picks.map((p) => ({ ...p, participantName: p.teamName || p.participantName }));
  } catch (error) {
    console.error('Error fetching draft picks:', error);
    return [];
  }
}

/**
 * The team on the clock picks; the commissioner (or a site admin) may pick for any team
 * with isAdminOverride. Who is calling is read from the session, not from the browser.
 */
export async function makeDraftPick(draftId: number, participantId: number, playerId: number, isAdminOverride: boolean = false) {
  try {
    const user = await currentUser();
    if (!user) return { error: 'Log in to draft' };

    const [draft] = await db.select().from(drafts).where(eq(drafts.id, draftId)).limit(1);
    if (!draft) return { error: 'Draft not found' };
    if (draft.isComplete) return { error: 'Draft is already complete' };
    if (!draft.leagueId) return { error: 'This draft is not attached to a league' };
    const league = await loadLeague(draft.leagueId);
    if (!league) return { error: 'League not found' };

    const order = await db
      .select({ participantId: draftOrder.participantId, auth0Id: participants.auth0Id })
      .from(draftOrder)
      .innerJoin(participants, eq(draftOrder.participantId, participants.id))
      .where(eq(draftOrder.draftId, draftId))
      .orderBy(draftOrder.pickOrder);
    if (order.length === 0) return { error: 'Draft order not found' };

    const onTheClock = order[pickerIndex(draft.currentRound, draft.currentPick, order.length)];
    if (isAdminOverride) {
      if (!canManageLeague(user, league)) return { error: 'Only the commissioner can pick for another team' };
      if (!order.some((o) => o.participantId === participantId)) return { error: 'That team is not in this draft' };
    } else if (onTheClock.participantId !== participantId || onTheClock.auth0Id !== user.sub) {
      return { error: 'It is not your turn to pick' };
    }

    const existingPick = await db
      .select({ id: draftPicks.id })
      .from(draftPicks)
      .where(and(eq(draftPicks.draftId, draftId), eq(draftPicks.playerId, playerId)))
      .limit(1);
    if (existingPick.length > 0) return { error: 'Player already drafted' };

    const [player] = await db.select().from(players).where(eq(players.id, playerId)).limit(1);
    if (!player) return { error: 'Player not found' };

    const teams = order.length;
    await db.insert(draftPicks).values({
      draftId,
      participantId,
      playerId,
      round: draft.currentRound,
      pickNumber: (draft.currentRound - 1) * teams + draft.currentPick,
    });

    const seasonId = await getOrCreateLeagueSeason(participantId, league.id, league.seasonYear);
    await db.insert(rosterEntries).values({
      participantId,
      seasonId,
      playerId,
      playerName: player.name,
      position: player.position,
      team: player.team,
    });

    let newPick = draft.currentPick + 1;
    let newRound = draft.currentRound;
    let isComplete = false;
    if (newPick > teams) {
      newPick = 1;
      newRound += 1;
      isComplete = newRound > draft.totalRounds;
    }

    await db
      .update(drafts)
      .set({
        currentPick: newPick,
        currentRound: newRound,
        isComplete,
        pickDeadline: isComplete ? null : nextPickDeadline(league),
        updatedAt: new Date(),
      })
      .where(eq(drafts.id, draftId));

    if (isComplete) {
      await db.update(leagues).set({ status: 'in_season' }).where(eq(leagues.id, league.id));
    }

    revalidatePath('/draft');
    return { success: true };
  } catch (error) {
    console.error('Error making draft pick:', error);
    return { error: 'Failed to make draft pick' };
  }
}

export async function getCurrentPicker(draftId: number) {
  try {
    const [draft] = await db.select().from(drafts).where(eq(drafts.id, draftId)).limit(1);
    if (!draft) return null;

    const order = await db
      .select({
        participantId: draftOrder.participantId,
        pickOrder: draftOrder.pickOrder,
        participantName: participants.name,
        teamName: leagueMembers.teamName,
        auth0Id: participants.auth0Id,
      })
      .from(draftOrder)
      .innerJoin(participants, eq(draftOrder.participantId, participants.id))
      .leftJoin(
        leagueMembers,
        and(eq(leagueMembers.participantId, participants.id), eq(leagueMembers.leagueId, draft.leagueId ?? -1)),
      )
      .where(eq(draftOrder.draftId, draftId))
      .orderBy(draftOrder.pickOrder);

    const picker = order[pickerIndex(draft.currentRound, draft.currentPick, order.length)];
    return picker ? { ...picker, participantName: picker.teamName || picker.participantName } : null;
  } catch (error) {
    console.error('Error getting current picker:', error);
    return null;
  }
}
