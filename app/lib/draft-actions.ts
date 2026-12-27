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
import { loadDraftContext, nextPickDeadline, onTheClock, pickerIndex, recordPick, runDueAutopicks } from '@/app/lib/draft-core';
import { isKnockout, rosterSize } from '@/app/lib/knockout/rules';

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

    // Knockout: one round per roster spot. Classic: the commissioner's choice.
    const rounds = isKnockout(league) ? rosterSize(league.settings) : (totalRounds ?? league.settings?.totalRounds ?? 7);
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
      league: league ? { id: league.id, name: league.name, type: league.type, settings: league.settings } : null,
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
 * Anyone may pick during the overnight pause; the clock just doesn't run then.
 */
export async function makeDraftPick(draftId: number, participantId: number, playerId: number, isAdminOverride: boolean = false) {
  try {
    const user = await currentUser();
    if (!user) return { error: 'Log in to draft' };

    await runDueAutopicks(draftId); // settle any expired clock first
    const ctx = await loadDraftContext(draftId);
    if ('error' in ctx) return ctx;

    const team = onTheClock(ctx);
    if (isAdminOverride) {
      if (!canManageLeague(user, ctx.league)) return { error: 'Only the commissioner can pick for another team' };
      if (!ctx.order.some((o) => o.participantId === participantId)) return { error: 'That team is not in this draft' };
    } else if (!team || team.participantId !== participantId || team.auth0Id !== user.sub) {
      return { error: 'It is not your turn to pick' };
    }

    const result = await recordPick(ctx, participantId, playerId);
    if ('error' in result) return result;
    revalidatePath('/draft');
    return { success: true };
  } catch (error) {
    console.error('Error making draft pick:', error);
    return { error: 'Failed to make draft pick' };
  }
}

/** Called by the draft board as it polls: makes any autopick whose clock has run out. */
export async function tickDraft(draftId: number) {
  try {
    const made = await runDueAutopicks(draftId);
    return { autopicks: made.length };
  } catch (error) {
    console.error('Error running autopicks:', error);
    return { autopicks: 0 };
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
