/**
 * Everything in a Knockout league that happens on a schedule rather than on a click. Called every
 * 5 minutes (api/cron/knockout, Vercel cron). Every step is safe to repeat: it acts only on work that's due
 * and not yet done, and claims that work before doing it.
 */
import { db } from '@/app/lib/db';
import { leagues } from '@/app/lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { runDueAutopicks } from '@/app/lib/draft-core';
import { ensureFreshSchedule } from '@/app/lib/knockout/schedule';
import { ensureCurrentLineups, finalizeDueWeeks } from '@/app/lib/knockout/season';
import { processDueWaivers, releaseStartedPlayers } from '@/app/lib/knockout/waivers';

export async function runDueWork(now = new Date()) {
  const autopicks = await runDueAutopicks();

  const active = await db.select().from(leagues).where(and(eq(leagues.type, 'knockout'), eq(leagues.status, 'in_season')));
  for (const season of new Set(active.map((l) => l.seasonYear))) await ensureFreshSchedule(season, 5);

  const cuts = await finalizeDueWeeks(now);

  let waiversAwarded = 0;
  for (const league of active) {
    waiversAwarded += (await processDueWaivers(league, now)).awarded;
    await releaseStartedPlayers(league, now);
    // Leagues still in season after the cut: give every team a lineup for the week in play
    const [fresh] = await db.select().from(leagues).where(eq(leagues.id, league.id));
    if (fresh?.status === 'in_season') await ensureCurrentLineups(fresh);
  }
  return { autopicks: autopicks.length, cuts, waiversAwarded };
}
