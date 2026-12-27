/**
 * Knockout waivers and free agents.
 *  - A cut team's players sit on waivers until the league deadline (default Wed 19:00 CT).
 *    Surviving teams place sealed FAAB bids ($0 allowed); highest bid wins, ties go to the
 *    earliest claim. A full roster must name a valid drop.
 *  - The same goes for every unrostered player once his NFL team's game kicks off: he goes on
 *    waivers until the next deadline (after the Conference round, the Wednesday before the Super Bowl).
 *  - Everyone else not on a roster (undrafted, dropped, unclaimed) is a free agent: first come,
 *    first served for $0, until his game kicks off.
 *  - Only players on NFL teams still in the playoffs can be picked up.
 */
import { db } from '@/app/lib/db';
import {
  leagueMembers,
  lineups,
  players,
  rosterEntries,
  seasons,
  transactions,
  waiverClaims,
  waiverPlayers,
  type League,
} from '@/app/lib/db/schema';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { eligiblePositions, rosterSize } from '@/app/lib/knockout/rules';
import { currentPlayoffWeek, eliminatedNflTeams, lockedTeams, startedGames } from '@/app/lib/knockout/schedule';
import { waiverClearTime } from '@/app/lib/knockout/season';
import { teamRoster } from '@/app/lib/knockout/lineup';
import { getOrCreateLeagueSeason } from '@/app/lib/league-season';

type Fail = { error: string };

async function member(leagueId: number, participantId: number) {
  const [m] = await db
    .select()
    .from(leagueMembers)
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.participantId, participantId)))
    .limit(1);
  return m ?? null;
}

/** Player ids on any roster in the league. */
async function rosteredIds(leagueId: number): Promise<Set<number>> {
  const rows = await db
    .select({ playerId: rosterEntries.playerId })
    .from(rosterEntries)
    .innerJoin(seasons, eq(rosterEntries.seasonId, seasons.id))
    .where(eq(seasons.leagueId, leagueId));
  return new Set(rows.map((r) => r.playerId).filter((id): id is number => id !== null));
}

/** Waiver entries still waiting to clear. */
async function openWaivers(leagueId: number) {
  return db
    .select()
    .from(waiverPlayers)
    .where(and(eq(waiverPlayers.leagueId, leagueId), isNull(waiverPlayers.processedAt)));
}

/**
 * Put every unrostered player whose NFL team has kicked off (in a round whose waivers haven't
 * cleared yet) on waivers. Safe to call any time: one waiver entry per player per round.
 */
export async function releaseStartedPlayers(league: League, now = new Date()) {
  const games = (await startedGames(league.seasonYear, now)).filter((g) => g.homeTeam !== 'TBD' && g.awayTeam !== 'TBD');
  if (games.length === 0) return 0;
  const out = await eliminatedNflTeams(league.seasonYear);
  const rostered = await rosteredIds(league.id);
  let added = 0;
  for (const g of games) {
    const clearsAt = await waiverClearTime(league, g.week, new Date(g.kickoff));
    if (clearsAt <= now) continue;
    const teams = [g.homeTeam, g.awayTeam].filter((t) => !out.has(t));
    if (teams.length === 0) continue;
    const pool = await db
      .select({ id: players.id })
      .from(players)
      .where(and(inArray(players.team, teams), eq(players.isDraftEligible, true), inArray(players.position, eligiblePositions(league.settings))));
    const ids = pool.map((p) => p.id).filter((id) => !rostered.has(id));
    if (ids.length === 0) continue;
    const rows = await db
      .insert(waiverPlayers)
      .values(ids.map((playerId) => ({ leagueId: league.id, playerId, releasedWeek: g.week, clearsAt })))
      .onConflictDoNothing()
      .returning({ id: waiverPlayers.id });
    added += rows.length;
  }
  return added;
}

/** Move a player onto a team (and optionally another off), keeping lineups consistent. */
async function applyMove(league: League, participantId: number, addPlayerId: number, dropPlayerId: number | null) {
  const week = await currentPlayoffWeek(league.seasonYear);
  if (dropPlayerId) {
    const seasonRows = await db
      .select({ id: seasons.id })
      .from(seasons)
      .where(and(eq(seasons.leagueId, league.id), eq(seasons.participantId, participantId)));
    if (seasonRows.length) {
      await db
        .delete(rosterEntries)
        .where(and(inArray(rosterEntries.seasonId, seasonRows.map((s) => s.id)), eq(rosterEntries.playerId, dropPlayerId)));
    }
    // The dropped player leaves this week's lineup (and any later one)
    await db
      .delete(lineups)
      .where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), eq(lineups.playerId, dropPlayerId), gte(lineups.week, week)));
  }
  const [player] = await db.select().from(players).where(eq(players.id, addPlayerId)).limit(1);
  const seasonId = await getOrCreateLeagueSeason(participantId, league.id, league.seasonYear);
  await db.insert(rosterEntries).values({
    participantId,
    seasonId,
    playerId: addPlayerId,
    playerName: player.name,
    position: player.position,
    team: player.team,
  });
}

/** Checks shared by claims and free-agent adds: a surviving team, an eligible player, a valid drop. */
async function checkMove(league: League, participantId: number, playerId: number, dropPlayerId: number | null, forProcessing = false): Promise<Fail | null> {
  const m = await member(league.id, participantId);
  if (!m) return { error: 'That team is not in this league' };
  if (m.eliminatedWeek !== null) return { error: 'This team has been knocked out' };

  const [player] = await db.select().from(players).where(eq(players.id, playerId)).limit(1);
  if (!player) return { error: 'Player not found' };
  if (!eligiblePositions(league.settings).includes(player.position)) return { error: `This league doesn't use ${player.position}s` };
  if ((await eliminatedNflTeams(league.seasonYear)).has(player.team)) return { error: `${player.team} is out of the playoffs` };

  const roster = await teamRoster(league.id, participantId);
  if (dropPlayerId !== null && !roster.some((p) => p.id === dropPlayerId)) return { error: 'The player to drop is not on your roster' };
  if (dropPlayerId === null && roster.length >= rosterSize(league.settings)) return { error: 'Your roster is full: choose a player to drop' };

  if (!forProcessing) {
    const week = await currentPlayoffWeek(league.seasonYear);
    const locked = await lockedTeams(league.seasonYear, week);
    const drop = roster.find((p) => p.id === dropPlayerId);
    if (drop && locked.has(drop.team)) return { error: `${drop.name}'s game has started; he can't be dropped this week` };
  }
  return null;
}

/** What's available in a league: free agents and players on waivers (with the viewer's own claims). */
export async function availablePlayers(league: League, viewerParticipantId: number | null) {
  if (league.status === 'in_season') await releaseStartedPlayers(league);
  const out = await eliminatedNflTeams(league.seasonYear);
  const rostered = await rosteredIds(league.id);
  const waivers = await openWaivers(league.id);
  const onWaivers = new Map(waivers.map((w) => [w.playerId, w]));
  const week = await currentPlayoffWeek(league.seasonYear);
  const locked = await lockedTeams(league.seasonYear, week);

  const pool = await db
    .select({ id: players.id, name: players.name, position: players.position, team: players.team, projectedPoints: players.projectedPoints })
    .from(players)
    .where(and(eq(players.isDraftEligible, true), inArray(players.position, eligiblePositions(league.settings))))
    .orderBy(sql`${players.projectedPoints} DESC NULLS LAST`, asc(players.name));

  const myClaims = viewerParticipantId
    ? await db
        .select()
        .from(waiverClaims)
        .where(and(eq(waiverClaims.leagueId, league.id), eq(waiverClaims.participantId, viewerParticipantId), eq(waiverClaims.status, 'pending')))
    : [];
  const claimByWaiver = new Map(myClaims.map((c) => [c.waiverPlayerId, c]));

  return pool
    .filter((p) => !rostered.has(p.id) && !out.has(p.team))
    .map((p) => {
      const w = onWaivers.get(p.id);
      const claim = w ? claimByWaiver.get(w.id) : undefined;
      return {
        ...p,
        status: w ? ('waivers' as const) : ('free' as const),
        waiverPlayerId: w?.id ?? null,
        clearsAt: w?.clearsAt ?? null,
        locked: locked.has(p.team),
        myClaim: claim ? { bid: claim.bid, dropPlayerId: claim.dropPlayerId } : null,
      };
    });
}

/** Place or update a sealed bid. Bids are checked again when waivers process. */
export async function submitClaim(league: League, participantId: number, waiverPlayerId: number, bid: number, dropPlayerId: number | null): Promise<Fail | { success: true }> {
  if (!Number.isInteger(bid) || bid < 0) return { error: 'Bids are whole dollars, $0 or more' };
  const [w] = await db.select().from(waiverPlayers).where(and(eq(waiverPlayers.id, waiverPlayerId), eq(waiverPlayers.leagueId, league.id))).limit(1);
  if (!w || w.processedAt || w.clearsAt <= new Date()) return { error: 'That player is no longer on waivers' };
  const fail = await checkMove(league, participantId, w.playerId, dropPlayerId);
  if (fail) return fail;
  const m = await member(league.id, participantId);
  if (bid > (m?.waiverBudgetRemaining ?? 0)) return { error: `You have $${m?.waiverBudgetRemaining ?? 0} left` };

  await db
    .insert(waiverClaims)
    .values({ leagueId: league.id, participantId, waiverPlayerId, bid, dropPlayerId })
    .onConflictDoUpdate({
      target: [waiverClaims.participantId, waiverClaims.waiverPlayerId],
      set: { bid, dropPlayerId, status: 'pending', createdAt: sql`CASE WHEN ${waiverClaims.status} = 'pending' THEN ${waiverClaims.createdAt} ELSE now() END` },
    });
  return { success: true };
}

export async function cancelClaim(league: League, participantId: number, waiverPlayerId: number) {
  await db
    .update(waiverClaims)
    .set({ status: 'cancelled' })
    .where(and(eq(waiverClaims.leagueId, league.id), eq(waiverClaims.participantId, participantId), eq(waiverClaims.waiverPlayerId, waiverPlayerId), eq(waiverClaims.status, 'pending')));
  return { success: true as const };
}

/** Add a free agent now (no bid), until his game kicks off. */
export async function addFreeAgent(league: League, participantId: number, playerId: number, dropPlayerId: number | null): Promise<Fail | { success: true }> {
  if ((await rosteredIds(league.id)).has(playerId)) return { error: 'That player is already on a roster' };
  await releaseStartedPlayers(league);
  if ((await openWaivers(league.id)).some((w) => w.playerId === playerId)) return { error: 'That player is on waivers: place a bid instead' };
  const fail = await checkMove(league, participantId, playerId, dropPlayerId);
  if (fail) return fail;
  const week = await currentPlayoffWeek(league.seasonYear);
  const [player] = await db.select().from(players).where(eq(players.id, playerId)).limit(1);
  if ((await lockedTeams(league.seasonYear, week)).has(player.team)) return { error: `${player.name}'s game has started` };

  await applyMove(league, participantId, playerId, dropPlayerId);
  await db.insert(transactions).values({ leagueId: league.id, participantId, kind: 'free_agent', playerId, dropPlayerId, bid: 0 });
  await releaseStartedPlayers(league); // a dropped player whose team already played goes on waivers
  return { success: true };
}

/** Drop a player outright (he becomes a free agent), unless his game has started. */
export async function dropPlayer(league: League, participantId: number, playerId: number): Promise<Fail | { success: true }> {
  const m = await member(league.id, participantId);
  if (!m || m.eliminatedWeek !== null) return { error: 'This team can no longer make moves' };
  const roster = await teamRoster(league.id, participantId);
  const p = roster.find((r) => r.id === playerId);
  if (!p) return { error: 'That player is not on your roster' };
  const week = await currentPlayoffWeek(league.seasonYear);
  if ((await lockedTeams(league.seasonYear, week)).has(p.team)) return { error: `${p.name}'s game has started` };

  const seasonRows = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, league.id), eq(seasons.participantId, participantId)));
  await db.delete(rosterEntries).where(and(inArray(rosterEntries.seasonId, seasonRows.map((s) => s.id)), eq(rosterEntries.playerId, playerId)));
  await db.delete(lineups).where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), eq(lineups.playerId, playerId), gte(lineups.week, week)));
  await db.insert(transactions).values({ leagueId: league.id, participantId, kind: 'drop', playerId });
  await releaseStartedPlayers(league); // if his team already played, he goes on waivers
  return { success: true };
}

/**
 * Process every waiver batch whose deadline has passed: highest bid first (earliest claim on
 * ties), each claim re-checked against the team's budget and roster at that moment.
 */
export async function processDueWaivers(league: League, now = new Date()) {
  const due = await db
    .select()
    .from(waiverPlayers)
    .where(and(eq(waiverPlayers.leagueId, league.id), isNull(waiverPlayers.processedAt), lte(waiverPlayers.clearsAt, now)));
  if (due.length === 0) return { processed: 0, awarded: 0 };

  // Claim the batch first so a concurrent run can't process it too
  const claimedBatch = await db
    .update(waiverPlayers)
    .set({ processedAt: now })
    .where(and(inArray(waiverPlayers.id, due.map((w) => w.id)), isNull(waiverPlayers.processedAt)))
    .returning();
  if (claimedBatch.length === 0) return { processed: 0, awarded: 0 };
  const playerByWaiver = new Map(claimedBatch.map((w) => [w.id, w.playerId]));

  const claims = await db
    .select()
    .from(waiverClaims)
    .where(and(inArray(waiverClaims.waiverPlayerId, claimedBatch.map((w) => w.id)), eq(waiverClaims.status, 'pending')))
    .orderBy(desc(waiverClaims.bid), asc(waiverClaims.createdAt), asc(waiverClaims.id));

  const awardedWaivers = new Set<number>();
  let awarded = 0;
  for (const c of claims) {
    const settle = (status: 'won' | 'lost' | 'invalid', note?: string) =>
      db.update(waiverClaims).set({ status, note: note ?? null, processedAt: now }).where(eq(waiverClaims.id, c.id));
    if (awardedWaivers.has(c.waiverPlayerId)) {
      await settle('lost', 'Outbid');
      continue;
    }
    const playerId = playerByWaiver.get(c.waiverPlayerId)!;
    const fail = await checkMove(league, c.participantId, playerId, c.dropPlayerId, true);
    const m = await member(league.id, c.participantId);
    if (fail || !m) {
      await settle('invalid', fail?.error ?? 'Team not found');
      continue;
    }
    if ((m.waiverBudgetRemaining ?? 0) < c.bid) {
      await settle('invalid', 'Not enough budget left');
      continue;
    }
    await applyMove(league, c.participantId, playerId, c.dropPlayerId);
    await db
      .update(leagueMembers)
      .set({ waiverBudgetRemaining: (m.waiverBudgetRemaining ?? 0) - c.bid })
      .where(eq(leagueMembers.id, m.id));
    await db.insert(transactions).values({ leagueId: league.id, participantId: c.participantId, kind: 'waiver', playerId, dropPlayerId: c.dropPlayerId, bid: c.bid });
    await settle('won');
    awardedWaivers.add(c.waiverPlayerId);
    awarded++;
  }
  // Unclaimed players simply become free agents: their waiver rows are processed and they're on no roster.
  return { processed: claimedBatch.length, awarded };
}
