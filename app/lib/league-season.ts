import { db } from '@/app/lib/db';
import { leagues, leagueMembers, seasons } from '@/app/lib/db/schema';
import { and, desc, eq } from 'drizzle-orm';

/**
 * A participant's roster container in one league. roster_entries hang off seasons; the year is kept
 * on the row because the scoring queries select rosters by year.
 */
export async function getOrCreateLeagueSeason(participantId: number, leagueId: number, year: number): Promise<number> {
  const [existing] = await db
    .select({ id: seasons.id })
    .from(seasons)
    .where(and(eq(seasons.participantId, participantId), eq(seasons.leagueId, leagueId)))
    .limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(seasons)
    .values({ participantId, leagueId, year, isActive: true })
    .returning({ id: seasons.id });
  return created.id;
}

/** The newest league a participant belongs to, for actions that don't name one. */
export async function latestLeagueForParticipant(participantId: number) {
  const [row] = await db
    .select({ id: leagues.id, seasonYear: leagues.seasonYear })
    .from(leagueMembers)
    .innerJoin(leagues, eq(leagueMembers.leagueId, leagues.id))
    .where(eq(leagueMembers.participantId, participantId))
    .orderBy(desc(leagues.seasonYear), desc(leagues.createdAt))
    .limit(1);
  return row ?? null;
}
