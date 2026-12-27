/**
 * Draft mechanics shared by manual picks (draft-actions) and autopick (knockout engine).
 * No session checks here: callers authorize first.
 */
import { db } from '@/app/lib/db';
import { drafts, draftOrder, draftPicks, rosterEntries, participants, players, leagues, weeklyActuals, type League, type Draft } from '@/app/lib/db/schema';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { getOrCreateLeagueSeason } from '@/app/lib/league-season';
import { addAwakeTime, eligiblePositions, isKnockout, rosterSlots, sleepWindow, FLEX_POSITIONS } from '@/app/lib/knockout/rules';

export type DraftContext = {
  draft: Draft;
  league: League;
  order: { participantId: number; auth0Id: string | null }[];
};

/** Index into the draft order of whoever is on the clock (snake: odd rounds forward, even rounds back). */
export function pickerIndex(currentRound: number, currentPick: number, teams: number) {
  return currentRound % 2 === 1 ? currentPick - 1 : teams - currentPick;
}

/** Knockout leagues run a slow draft: each pick gets settings.pickHours of awake time on the clock. */
export function nextPickDeadline(league: League, from = new Date()): Date | null {
  if (!isKnockout(league)) return null;
  return addAwakeTime(from, league.settings?.pickHours ?? 2, sleepWindow(league.settings));
}

export async function loadDraftContext(draftId: number): Promise<DraftContext | { error: string }> {
  const [draft] = await db.select().from(drafts).where(eq(drafts.id, draftId)).limit(1);
  if (!draft) return { error: 'Draft not found' };
  if (!draft.leagueId) return { error: 'This draft is not attached to a league' };
  const [league] = await db.select().from(leagues).where(eq(leagues.id, draft.leagueId)).limit(1);
  if (!league) return { error: 'League not found' };
  const order = await db
    .select({ participantId: draftOrder.participantId, auth0Id: participants.auth0Id })
    .from(draftOrder)
    .innerJoin(participants, eq(draftOrder.participantId, participants.id))
    .where(eq(draftOrder.draftId, draftId))
    .orderBy(draftOrder.pickOrder);
  if (order.length === 0) return { error: 'Draft order not found' };
  return { draft, league, order };
}

export function onTheClock(ctx: DraftContext) {
  return ctx.order[pickerIndex(ctx.draft.currentRound, ctx.draft.currentPick, ctx.order.length)];
}

/**
 * Record a pick for `participantId` at the draft's current position. The turn is claimed with a
 * conditional update, so two requests (a person and the autopick) can never make the same pick.
 */
export async function recordPick(ctx: DraftContext, participantId: number, playerId: number): Promise<{ success: true } | { error: string }> {
  const { draft, league, order } = ctx;
  if (draft.isComplete) return { error: 'Draft is already complete' };

  const [player] = await db.select().from(players).where(eq(players.id, playerId)).limit(1);
  if (!player) return { error: 'Player not found' };
  if (isKnockout(league)) {
    if (!player.isDraftEligible) return { error: `${player.name} is not eligible for this draft` };
    if (!eligiblePositions(league.settings).includes(player.position)) {
      return { error: `This league doesn't use ${player.position}s` };
    }
  }
  const [taken] = await db
    .select({ id: draftPicks.id })
    .from(draftPicks)
    .where(and(eq(draftPicks.draftId, draft.id), eq(draftPicks.playerId, playerId)))
    .limit(1);
  if (taken) return { error: 'Player already drafted' };

  const teams = order.length;
  let newPick = draft.currentPick + 1;
  let newRound = draft.currentRound;
  let isComplete = false;
  if (newPick > teams) {
    newPick = 1;
    newRound += 1;
    isComplete = newRound > draft.totalRounds;
  }

  const claimed = await db
    .update(drafts)
    .set({
      currentPick: newPick,
      currentRound: newRound,
      isComplete,
      pickDeadline: isComplete ? null : nextPickDeadline(league),
      updatedAt: new Date(),
    })
    .where(and(eq(drafts.id, draft.id), eq(drafts.currentRound, draft.currentRound), eq(drafts.currentPick, draft.currentPick), eq(drafts.isComplete, false)))
    .returning({ id: drafts.id });
  if (claimed.length === 0) return { error: 'That pick was just made; refresh the board' };

  await db.insert(draftPicks).values({
    draftId: draft.id,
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

  if (isComplete) await db.update(leagues).set({ status: 'in_season' }).where(eq(leagues.id, league.id));
  return { success: true };
}

/** Positions that would fill one of the team's still-empty starting slots. */
function neededPositions(league: League, owned: string[]): string[] {
  const slots = rosterSlots(league.settings);
  const counts: Record<string, number> = {};
  for (const p of owned) counts[p] = (counts[p] ?? 0) + 1;
  const needed = new Set<string>();
  let flexUsed = 0;
  for (const [slot, n] of Object.entries(slots)) {
    if (slot === 'BN' || slot === 'FLEX') continue;
    const have = counts[slot] ?? 0;
    if (have < n) needed.add(slot);
    else flexUsed += have - n; // extras can fill FLEX
  }
  if (flexUsed < (slots.FLEX ?? 0)) FLEX_POSITIONS.forEach((p) => needed.add(p));
  return [...needed].filter((p) => eligiblePositions(league.settings).includes(p));
}

/**
 * Best available player for a team: fill an empty starting slot first, else best overall.
 * Ranked by projected points, then last regular season's average, then name.
 */
export async function chooseAutopick(ctx: DraftContext, participantId: number): Promise<number | null> {
  const { draft, league } = ctx;
  const owned = await db
    .select({ position: players.position })
    .from(draftPicks)
    .innerJoin(players, eq(draftPicks.playerId, players.id))
    .where(and(eq(draftPicks.draftId, draft.id), eq(draftPicks.participantId, participantId)));
  const allowed = eligiblePositions(league.settings);
  const needed = neededPositions(league, owned.map((o) => o.position));

  const avg = sql<number>`(SELECT AVG(${weeklyActuals.fantasyPoints}) FROM ${weeklyActuals}
    WHERE ${weeklyActuals.playerId} = ${players.id} AND ${weeklyActuals.season} = ${league.seasonYear} AND ${weeklyActuals.week} <= 18)`;
  for (const positions of needed.length ? [needed, allowed] : [allowed]) {
    const [best] = await db
      .select({ id: players.id })
      .from(players)
      .where(
        and(
          eq(players.isDraftEligible, true),
          inArray(players.position, positions),
          sql`NOT EXISTS (SELECT 1 FROM ${draftPicks} dp WHERE dp.draft_id = ${draft.id} AND dp.player_id = ${players.id})`,
        ),
      )
      .orderBy(sql`${players.projectedPoints} DESC NULLS LAST`, sql`${avg} DESC NULLS LAST`, asc(players.name))
      .limit(1);
    if (best) return best.id;
  }
  return null;
}

/**
 * Make every autopick that is due: knockout drafts whose pick clock has run out. Each autopick
 * starts the next team's clock, so this stops as soon as the clock is in the future again.
 */
export async function runDueAutopicks(onlyDraftId?: number): Promise<{ draftId: number; participantId: number; playerId: number }[]> {
  const due = await db
    .select({ id: drafts.id })
    .from(drafts)
    .innerJoin(leagues, eq(drafts.leagueId, leagues.id))
    .where(
      and(
        eq(drafts.isComplete, false),
        eq(leagues.type, 'knockout'),
        lte(drafts.pickDeadline, new Date()),
        onlyDraftId ? eq(drafts.id, onlyDraftId) : undefined,
      ),
    );

  const made: { draftId: number; participantId: number; playerId: number }[] = [];
  for (const { id } of due) {
    for (let guard = 0; guard < 500; guard++) {
      const ctx = await loadDraftContext(id);
      if ('error' in ctx || ctx.draft.isComplete || !ctx.draft.pickDeadline || ctx.draft.pickDeadline > new Date()) break;
      const team = onTheClock(ctx);
      const playerId = await chooseAutopick(ctx, team.participantId);
      if (!playerId) break;
      const result = await recordPick(ctx, team.participantId, playerId);
      if ('error' in result) break; // someone else just picked; the next pass will see the new state
      made.push({ draftId: id, participantId: team.participantId, playerId });
    }
  }
  return made;
}
