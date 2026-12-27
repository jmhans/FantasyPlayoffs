/**
 * The weekly cut: Tuesday 06:00 US Central after a playoff week's last game is final, the team
 * with the lowest starter score is knocked out (tie: lower season total; still tied: the
 * commissioner decides). Its players go on waivers until the league's waiver deadline.
 */
import { db } from '@/app/lib/db';
import { leagues, leagueMembers, leagueWeeks, lineups, nflGames, players, rosterEntries, seasons, transactions, waiverPlayers, participants, type League } from '@/app/lib/db/schema';
import { and, eq, gt, inArray, isNull, min } from 'drizzle-orm';
import { PLAYOFF_WEEKS, WEEK_LABEL, eligiblePositions, nextZoned, zonedParts } from '@/app/lib/knockout/rules';
import { weekFinishedAfter, currentPlayoffWeek } from '@/app/lib/knockout/schedule';
import { ensureLineup, knockoutScores } from '@/app/lib/knockout/lineup';
import { syncWeeklyActuals } from '@/app/lib/actuals-actions';

const CUT_DOW = 2; // Tuesday
const CUT_TIME = '06:00';

/** The first `dow` at `hhmm` (league zone) strictly after `after`. */
export function nextWeekdayAt(after: Date, dow: number, hhmm: string, tz?: string): Date {
  let t = nextZoned(after, hhmm, tz);
  for (let i = 0; i < 8 && zonedParts(t, tz).dow !== dow; i++) t = nextZoned(t, hhmm, tz);
  return t;
}

/** When the cut for a week runs: the Tuesday 06:00 after its last kickoff. */
export function cutTime(lastKickoff: Date) {
  return nextWeekdayAt(lastKickoff, CUT_DOW, CUT_TIME);
}

/** The playoff week after `week` (Conference → Super Bowl skips the Pro Bowl week), or null. */
export function nextPlayoffWeek(week: number): number | null {
  const i = PLAYOFF_WEEKS.indexOf(week);
  return i >= 0 && i < PLAYOFF_WEEKS.length - 1 ? PLAYOFF_WEEKS[i + 1] : null;
}

async function firstKickoff(season: number, week: number): Promise<Date | null> {
  const [row] = await db.select({ first: min(nflGames.kickoff) }).from(nflGames).where(and(eq(nflGames.season, season), eq(nflGames.week, week)));
  return row?.first ? new Date(row.first) : null;
}

/**
 * When players released after `week` clear waivers: the last waiver deadline (default Wed 19:00 CT)
 * before the next round's first kickoff. Usually that's the next day; in the two-week gap before
 * the Super Bowl it's the Wednesday before the Super Bowl, so nothing processes in the off week.
 */
export async function waiverClearTime(league: League, week: number, from = new Date()) {
  const d = league.settings?.waiverDeadline ?? { dow: 3, time: '19:00', tz: 'America/Chicago' };
  let clears = nextWeekdayAt(from, d.dow, d.time, d.tz);
  const next = nextPlayoffWeek(week);
  const kickoff = next ? await firstKickoff(league.seasonYear, next) : null;
  if (kickoff) {
    for (let later = nextWeekdayAt(clears, d.dow, d.time, d.tz); later < kickoff; later = nextWeekdayAt(later, d.dow, d.time, d.tz)) {
      clears = later;
    }
  }
  return clears;
}

async function aliveMembers(leagueId: number) {
  return db
    .select({ participantId: leagueMembers.participantId })
    .from(leagueMembers)
    .where(and(eq(leagueMembers.leagueId, leagueId), isNull(leagueMembers.eliminatedWeek)));
}

/** Make sure every surviving team has a lineup for the week in play (default one if they never set it). */
export async function ensureCurrentLineups(league: League) {
  const week = await currentPlayoffWeek(league.seasonYear);
  for (const m of await aliveMembers(league.id)) await ensureLineup(league, m.participantId, week);
}

/** Knock a team out after `week`: its roster goes on waivers (unless the season is over). */
export async function eliminateTeam(league: League, participantId: number, week: number, note?: string) {
  await db
    .update(leagueMembers)
    .set({ eliminatedWeek: week })
    .where(and(eq(leagueMembers.leagueId, league.id), eq(leagueMembers.participantId, participantId)));

  const seasonRows = await db
    .select({ id: seasons.id })
    .from(seasons)
    .where(and(eq(seasons.leagueId, league.id), eq(seasons.participantId, participantId)));
  const seasonIds = seasonRows.map((s) => s.id);
  const released = seasonIds.length
    ? await db.select({ playerId: rosterEntries.playerId }).from(rosterEntries).where(inArray(rosterEntries.seasonId, seasonIds))
    : [];
  if (seasonIds.length) await db.delete(rosterEntries).where(inArray(rosterEntries.seasonId, seasonIds));
  await db
    .delete(lineups)
    .where(and(eq(lineups.leagueId, league.id), eq(lineups.participantId, participantId), gt(lineups.week, week)));

  const next = nextPlayoffWeek(week);
  if (next) {
    const clearsAt = await waiverClearTime(league, week);
    const ids = released.map((r) => r.playerId).filter((id): id is number => id !== null);
    // Before the Super Bowl's two-week gap, every unrostered player on the two Super Bowl teams
    // goes on waivers too, so nobody can grab them first-come-first-served during the off week.
    if (next - week > 1) {
      const games = await db.select({ home: nflGames.homeTeam, away: nflGames.awayTeam }).from(nflGames)
        .where(and(eq(nflGames.season, league.seasonYear), eq(nflGames.week, next)));
      const teams = games.flatMap((g) => [g.home, g.away]).filter((t) => t && t !== 'TBD');
      if (teams.length) {
        const rostered = await db
          .select({ playerId: rosterEntries.playerId })
          .from(rosterEntries)
          .innerJoin(seasons, eq(rosterEntries.seasonId, seasons.id))
          .where(eq(seasons.leagueId, league.id));
        const onRoster = new Set(rostered.map((r) => r.playerId));
        const pool = await db
          .select({ id: players.id })
          .from(players)
          .where(and(inArray(players.team, teams), eq(players.isDraftEligible, true), inArray(players.position, eligiblePositions(league.settings))));
        for (const p of pool) if (!onRoster.has(p.id) && !ids.includes(p.id)) ids.push(p.id);
      }
    }
    if (ids.length) {
      await db
        .insert(waiverPlayers)
        .values(ids.map((playerId) => ({ leagueId: league.id, playerId, releasedWeek: week, clearsAt })))
        .onConflictDoNothing();
    }
  }
  await db.insert(transactions).values({
    leagueId: league.id,
    participantId,
    kind: 'cut',
    note: note ?? `Knocked out after ${WEEK_LABEL[week] ?? `week ${week}`}`,
  });
}

/**
 * Score a finished week and cut the lowest team. Claims the week first (unique row), so running
 * twice can't cut twice.
 */
export async function finalizeWeek(league: League, week: number) {
  const claimed = await db
    .insert(leagueWeeks)
    .values({ leagueId: league.id, week })
    .onConflictDoNothing()
    .returning({ id: leagueWeeks.id });
  if (claimed.length === 0) return { skipped: true };

  const scores = (await knockoutScores(league)).filter((s) => s.eliminatedWeek === null);
  const table = scores.map((s) => ({
    participantId: s.participantId,
    points: Math.round((s.weeks[week] ?? 0) * 100) / 100,
    seasonTotal: Math.round(PLAYOFF_WEEKS.filter((w) => w <= week).reduce((a, w) => a + (s.weeks[w] ?? 0), 0) * 100) / 100,
  }));

  const isFinal = week === PLAYOFF_WEEKS[PLAYOFF_WEEKS.length - 1];
  let eliminated: number | null = null;
  let note: string | null = null;
  if (isFinal) {
    // Super Bowl week: nobody is cut; the highest score wins (tie: higher season total, else co-champions)
    if (table.length > 0) {
      const high = Math.max(...table.map((t) => t.points));
      let top = table.filter((t) => t.points === high);
      if (top.length > 1) {
        const highTotal = Math.max(...top.map((t) => t.seasonTotal));
        top = top.filter((t) => t.seasonTotal === highTotal);
      }
      note = `champion:${top.map((t) => t.participantId).join(',')}`;
    }
  } else if (table.length > 1) {
    const low = Math.min(...table.map((t) => t.points));
    let tied = table.filter((t) => t.points === low);
    if (tied.length > 1) {
      const lowTotal = Math.min(...tied.map((t) => t.seasonTotal));
      tied = tied.filter((t) => t.seasonTotal === lowTotal);
    }
    if (tied.length === 1) {
      eliminated = tied[0].participantId;
    } else {
      note = `tie:${tied.map((t) => t.participantId).join(',')}`;
    }
  }

  await db.update(leagueWeeks).set({ scores: table, eliminatedParticipantId: eliminated, note }).where(eq(leagueWeeks.id, claimed[0].id));
  if (eliminated !== null) await eliminateTeam(league, eliminated, week);

  if (isFinal) {
    await db.update(leagues).set({ status: 'complete' }).where(eq(leagues.id, league.id));
  }
  return { week, eliminated, tie: !!note?.startsWith('tie:'), champions: note?.startsWith('champion:') ? note.slice(9).split(',').map(Number) : [] };
}

/** Commissioner breaks a tie the rules couldn't: cut one of the tied teams. */
export async function resolveTieCut(league: League, week: number, participantId: number) {
  const [row] = await db
    .select()
    .from(leagueWeeks)
    .where(and(eq(leagueWeeks.leagueId, league.id), eq(leagueWeeks.week, week)))
    .limit(1);
  if (!row || row.eliminatedParticipantId !== null || !row.note?.startsWith('tie:')) return { error: 'No tie to resolve for that week' };
  const tied = row.note.slice(4).split(',').map(Number);
  if (!tied.includes(participantId)) return { error: 'That team was not part of the tie' };

  const [{ name }] = await db.select({ name: participants.name }).from(participants).where(eq(participants.id, participantId));
  await db.update(leagueWeeks).set({ eliminatedParticipantId: participantId, note: `tie broken by commissioner` }).where(eq(leagueWeeks.id, row.id));
  await eliminateTeam(league, participantId, week, `${name} knocked out after ${WEEK_LABEL[week]} (commissioner broke a tie)`);
  return { success: true as const };
}

/** Finalize every week whose cut time has passed. Weeks are done in order; stops at the first one not due. */
export async function finalizeDueWeeks(now = new Date()) {
  const active = await db.select().from(leagues).where(and(eq(leagues.type, 'knockout'), eq(leagues.status, 'in_season')));
  const done: { leagueId: number; week: number; eliminated: number | null; tie: boolean }[] = [];
  for (const league of active) {
    const finalized = new Set(
      (await db.select({ week: leagueWeeks.week }).from(leagueWeeks).where(eq(leagueWeeks.leagueId, league.id))).map((r) => r.week),
    );
    for (const week of PLAYOFF_WEEKS) {
      if (finalized.has(week)) continue;
      const lastKickoff = await weekFinishedAfter(league.seasonYear, week);
      if (!lastKickoff || now < cutTime(lastKickoff)) break;
      await syncWeeklyActuals(league.seasonYear, week);
      const result = await finalizeWeek(league, week);
      if ('week' in result) done.push({ leagueId: league.id, week, eliminated: result.eliminated ?? null, tie: !!result.tie });
      break; // one week per run; the next run picks up any further week
    }
  }
  return done;
}
