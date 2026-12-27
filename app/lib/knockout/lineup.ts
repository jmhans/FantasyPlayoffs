/**
 * Knockout lineups: each week a team starts QB, RB, WR, TE and 2 FLEX from its roster; only
 * starters score. A player's spot locks when his NFL game kicks off.
 */
import { db } from '@/app/lib/db';
import { lineups, players, rosterEntries, seasons, weeklyActuals, leagueMembers, type League } from '@/app/lib/db/schema';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { PLAYOFF_WEEKS, slotAccepts, startingSlots } from '@/app/lib/knockout/rules';
import { lockedTeams } from '@/app/lib/knockout/schedule';

export type RosterPlayer = { id: number; name: string; position: string; team: string; projectedPoints: number | null };

/** The players on a team's roster in this league. */
export async function teamRoster(leagueId: number, participantId: number): Promise<RosterPlayer[]> {
  return db
    .select({ id: players.id, name: players.name, position: players.position, team: players.team, projectedPoints: players.projectedPoints })
    .from(rosterEntries)
    .innerJoin(seasons, eq(rosterEntries.seasonId, seasons.id))
    .innerJoin(players, eq(rosterEntries.playerId, players.id))
    .where(and(eq(seasons.leagueId, leagueId), eq(seasons.participantId, participantId)));
}

/** Fill `slots` from `pool` in order, best first, without reusing a player. */
function fillSlots(slots: string[], pool: RosterPlayer[], taken: Map<string, number>, used: Set<number>) {
  const ranked = [...pool].sort((a, b) => (b.projectedPoints ?? -1) - (a.projectedPoints ?? -1) || a.name.localeCompare(b.name));
  for (const slot of slots) {
    if (taken.has(slot)) continue;
    const pick = ranked.find((p) => !used.has(p.id) && slotAccepts(slot, p.position));
    if (pick) {
      taken.set(slot, pick.id);
      used.add(pick.id);
    }
  }
}

/**
 * A team's lineup for a week, creating a default the first time it's needed: last week's starters
 * who are still on the roster, then the best remaining players for any empty slot.
 */
export async function ensureLineup(league: League, participantId: number, week: number) {
  const existing = await db
    .select()
    .from(lineups)
    .where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), eq(lineups.week, week)));
  if (existing.length > 0) return existing;

  const roster = await teamRoster(league.id, participantId);
  if (roster.length === 0) return [];
  const onRoster = new Set(roster.map((p) => p.id));
  const slots = startingSlots(league.settings);
  const taken = new Map<string, number>();
  const used = new Set<number>();

  const [prev] = await db
    .select({ week: lineups.week })
    .from(lineups)
    .where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), lt(lineups.week, week)))
    .orderBy(desc(lineups.week))
    .limit(1);
  if (prev) {
    const prevRows = await db
      .select()
      .from(lineups)
      .where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), eq(lineups.week, prev.week)));
    for (const r of prevRows) {
      if (slots.includes(r.slot) && onRoster.has(r.playerId) && !used.has(r.playerId)) {
        taken.set(r.slot, r.playerId);
        used.add(r.playerId);
      }
    }
  }
  fillSlots(slots, roster, taken, used);

  const values = [...taken.entries()].map(([slot, playerId]) => ({ leagueId: league.id, participantId, week, slot, playerId }));
  if (values.length > 0) await db.insert(lineups).values(values).onConflictDoNothing();
  return db
    .select()
    .from(lineups)
    .where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), eq(lineups.week, week)));
}

/** Fantasy points per player for one week. */
export async function weekPoints(season: number, week: number, playerIds: number[]): Promise<Map<number, number>> {
  if (playerIds.length === 0) return new Map();
  const rows = await db
    .select({ playerId: weeklyActuals.playerId, points: weeklyActuals.fantasyPoints })
    .from(weeklyActuals)
    .where(and(eq(weeklyActuals.season, season), eq(weeklyActuals.week, week), inArray(weeklyActuals.playerId, playerIds)));
  return new Map(rows.map((r) => [r.playerId, Number(r.points) || 0]));
}

/** Everything the lineup page shows for one team and week. */
export async function lineupView(league: League, participantId: number, week: number, editableWeek: boolean) {
  const rows = editableWeek
    ? await ensureLineup(league, participantId, week)
    : await db.select().from(lineups).where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), eq(lineups.week, week)));
  const roster = await teamRoster(league.id, participantId);
  const locked = await lockedTeams(league.seasonYear, week);

  // Starters may include players since dropped (past weeks); look them up too
  const ids = [...new Set([...roster.map((p) => p.id), ...rows.map((r) => r.playerId)])];
  const info = ids.length
    ? await db.select({ id: players.id, name: players.name, position: players.position, team: players.team, projectedPoints: players.projectedPoints }).from(players).where(inArray(players.id, ids))
    : [];
  const byId = new Map(info.map((p) => [p.id, p]));
  const points = await weekPoints(league.seasonYear, week, ids);

  const bySlot = new Map(rows.map((r) => [r.slot, r.playerId]));
  const starterIds = new Set(rows.map((r) => r.playerId));
  const decorate = (id: number) => {
    const p = byId.get(id)!;
    return { ...p, locked: locked.has(p.team), points: points.get(id) ?? 0 };
  };
  const starters = startingSlots(league.settings).map((slot) => {
    const id = bySlot.get(slot);
    return { slot, player: id ? decorate(id) : null };
  });
  const bench = roster.filter((p) => !starterIds.has(p.id)).map((p) => decorate(p.id));
  const total = starters.reduce((sum, s) => sum + (s.player?.points ?? 0), 0);
  return { starters, bench, total };
}

/**
 * Put `playerId` in `slot` (or empty it with null). If the player was in another slot, the slot's
 * current occupant moves there when it fits, else to the bench. Locked players can't move.
 */
export async function setSlot(league: League, participantId: number, week: number, slot: string, playerId: number | null) {
  const slots = startingSlots(league.settings);
  if (!slots.includes(slot)) return { error: 'Unknown lineup spot' };
  const rows = await ensureLineup(league, participantId, week);
  const roster = await teamRoster(league.id, participantId);
  const rosterById = new Map(roster.map((p) => [p.id, p]));
  const locked = await lockedTeams(league.seasonYear, week);
  const isLocked = (id: number | undefined) => {
    if (!id) return false;
    const p = rosterById.get(id);
    return p ? locked.has(p.team) : true; // a starter no longer on the roster can't be changed here
  };

  const current = rows.find((r) => r.slot === slot)?.playerId;
  if (current === playerId) return { success: true as const };
  if (isLocked(current)) return { error: 'That spot is locked: the game has started' };

  let fromSlot: string | undefined;
  if (playerId !== null) {
    const incoming = rosterById.get(playerId);
    if (!incoming) return { error: 'That player is not on your roster' };
    if (!slotAccepts(slot, incoming.position)) return { error: `A ${incoming.position} can't play ${slot.replace(/\d+$/, '')}` };
    if (locked.has(incoming.team)) return { error: `${incoming.name}'s game has started` };
    fromSlot = rows.find((r) => r.playerId === playerId)?.slot;
  }

  const where = (s: string) =>
    and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), eq(lineups.week, week), eq(lineups.slot, s));
  // Clear both affected slots, then write the new arrangement
  await db.delete(lineups).where(where(slot));
  if (fromSlot) await db.delete(lineups).where(where(fromSlot));
  if (playerId !== null) await db.insert(lineups).values({ leagueId: league.id, participantId, week, slot, playerId });
  if (fromSlot && current) {
    const outgoing = rosterById.get(current);
    if (outgoing && slotAccepts(fromSlot, outgoing.position)) {
      await db.insert(lineups).values({ leagueId: league.id, participantId, week, slot: fromSlot, playerId: current });
    }
  }
  return { success: true as const };
}

/** Starter points per team for each playoff week, plus season totals (for standings and the cut). */
export async function knockoutScores(league: League) {
  const members = await db
    .select({ participantId: leagueMembers.participantId, eliminatedWeek: leagueMembers.eliminatedWeek })
    .from(leagueMembers)
    .where(eq(leagueMembers.leagueId, league.id));
  const rows = await db
    .select({
      participantId: lineups.participantId,
      week: lineups.week,
      points: sql<number>`COALESCE(SUM(${weeklyActuals.fantasyPoints}), 0)`,
    })
    .from(lineups)
    .leftJoin(
      weeklyActuals,
      and(eq(weeklyActuals.playerId, lineups.playerId), eq(weeklyActuals.week, lineups.week), eq(weeklyActuals.season, league.seasonYear)),
    )
    .where(and(eq(lineups.leagueId, league.id), inArray(lineups.week, PLAYOFF_WEEKS)))
    .groupBy(lineups.participantId, lineups.week);

  return members.map((m) => {
    const weeks: Record<number, number> = {};
    for (const r of rows) if (r.participantId === m.participantId) weeks[r.week] = Number(r.points) || 0;
    const total = Object.values(weeks).reduce((a, b) => a + b, 0);
    return { ...m, weeks, total };
  });
}
