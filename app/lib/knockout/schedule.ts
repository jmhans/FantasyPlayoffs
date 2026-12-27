/**
 * NFL playoff schedule from ESPN, stored in nfl_games: kickoff times lock lineup spots, and
 * "every game final" tells when a week is over.
 */
import { db } from '@/app/lib/db';
import { nflGames } from '@/app/lib/db/schema';
import { and, eq, isNotNull, lte, max } from 'drizzle-orm';
import { PLAYOFF_WEEKS, espnPlayoffWeek } from '@/app/lib/knockout/rules';

type EspnEvent = {
  id: string;
  date: string;
  status: { type: { name: string; completed: boolean } };
  competitions: { competitors: { homeAway: 'home' | 'away'; winner?: boolean; team: { abbreviation: string } }[] }[];
};

/** Fetch every playoff week's games for a season and upsert them. */
export async function syncPlayoffSchedule(season: number): Promise<number> {
  let count = 0;
  for (const week of PLAYOFF_WEEKS) {
    const res = await fetch(
      `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=3&week=${espnPlayoffWeek(week)}&dates=${season}`,
      { cache: 'no-store' },
    );
    if (!res.ok) continue;
    const events = ((await res.json()).events ?? []) as EspnEvent[];
    for (const e of events) {
      const teams = e.competitions[0]?.competitors ?? [];
      const home = teams.find((t) => t.homeAway === 'home')?.team.abbreviation ?? 'TBD';
      const away = teams.find((t) => t.homeAway === 'away')?.team.abbreviation ?? 'TBD';
      const values = {
        espnId: e.id,
        season,
        week,
        homeTeam: home,
        awayTeam: away,
        kickoff: new Date(e.date),
        completed: !!e.status?.type?.completed,
        winner: e.status?.type?.completed ? teams.find((t) => t.winner)?.team.abbreviation ?? null : null,
        status: e.status?.type?.name ?? null,
        updatedAt: new Date(),
      };
      await db.insert(nflGames).values(values).onConflictDoUpdate({ target: nflGames.espnId, set: values });
      count++;
    }
  }
  return count;
}

/** Refresh the schedule if it's older than `maxAgeMinutes` (cheap enough to call on page loads). */
export async function ensureFreshSchedule(season: number, maxAgeMinutes = 15) {
  const [row] = await db.select({ last: max(nflGames.updatedAt) }).from(nflGames).where(eq(nflGames.season, season));
  if (!row?.last || Date.now() - new Date(row.last).getTime() > maxAgeMinutes * 60_000) {
    try {
      await syncPlayoffSchedule(season);
    } catch (error) {
      console.error('Schedule sync failed:', error);
    }
  }
}

export async function weekGames(season: number, week: number) {
  return db.select().from(nflGames).where(and(eq(nflGames.season, season), eq(nflGames.week, week)));
}

/** The first playoff week that isn't over yet (or the Super Bowl once everything is final). */
export async function currentPlayoffWeek(season: number): Promise<number> {
  for (const week of PLAYOFF_WEEKS) {
    const games = await weekGames(season, week);
    if (games.length === 0 || games.some((g) => !g.completed)) return week;
  }
  return PLAYOFF_WEEKS[PLAYOFF_WEEKS.length - 1];
}

/** Teams whose game this week has kicked off: their players' lineup spots are locked. */
export async function lockedTeams(season: number, week: number, at = new Date()): Promise<Set<string>> {
  const started = await db
    .select({ home: nflGames.homeTeam, away: nflGames.awayTeam })
    .from(nflGames)
    .where(and(eq(nflGames.season, season), eq(nflGames.week, week), lte(nflGames.kickoff, at)));
  return new Set(started.flatMap((g) => [g.home, g.away]));
}

/** NFL teams knocked out of the playoffs so far (losers of final games). */
export async function eliminatedNflTeams(season: number): Promise<Set<string>> {
  const done = await db
    .select({ home: nflGames.homeTeam, away: nflGames.awayTeam, winner: nflGames.winner })
    .from(nflGames)
    .where(and(eq(nflGames.season, season), isNotNull(nflGames.winner)));
  return new Set(done.map((g) => (g.winner === g.home ? g.away : g.home)));
}

/** Every playoff game that has kicked off by `at`, any week. */
export async function startedGames(season: number, at = new Date()) {
  return db.select().from(nflGames).where(and(eq(nflGames.season, season), lte(nflGames.kickoff, at)));
}

/** When the week's last game ends we only know it's final; returns that game's kickoff, or null if not all final. */
export async function weekFinishedAfter(season: number, week: number): Promise<Date | null> {
  const games = await weekGames(season, week);
  if (games.length === 0 || games.some((g) => !g.completed)) return null;
  return new Date(Math.max(...games.map((g) => new Date(g.kickoff).getTime())));
}
