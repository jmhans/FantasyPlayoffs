import { text, serial, integer, timestamp, boolean, pgSchema, json, real, unique } from 'drizzle-orm/pg-core';

// Create a dedicated schema for FantasyPlayoffs
export const fantasyPlayoffsSchema = pgSchema('fantasy_playoffs');

// NFL Players table
export const players = fantasyPlayoffsSchema.table('players', {
  id: serial('id').primaryKey(),
  espnId: text('espn_id').unique(),
  name: text('name').notNull(),
  position: text('position').notNull(), // QB, RB, WR, TE, K, DEF
  team: text('team').notNull(), // Team abbreviation
  jerseyNumber: text('jersey_number'),
  status: text('status'), // ACTIVE, INJURED, etc.
  imageUrl: text('image_url'),
  metadata: json('metadata'), // Store additional ESPN data
  projectedPoints: integer('projected_points'), // Projected fantasy points from Sleeper
  projectionsUpdatedAt: timestamp('projections_updated_at'), // When projections were last synced
  isDraftEligible: boolean('is_draft_eligible').notNull().default(true), // Whether player is eligible for draft
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Weekly actuals table - stores actual fantasy points scored by players each week
export const weeklyActuals = fantasyPlayoffsSchema.table('weekly_actuals', {
  id: serial('id').primaryKey(),
  playerId: integer('player_id')
    .notNull()
    .references(() => players.id, { onDelete: 'cascade' }),
  espnId: text('espn_id').notNull(), // Denormalized for easier querying
  season: integer('season').notNull(),
  week: integer('week').notNull(),
  fantasyPoints: real('fantasy_points').notNull(), // Actual fantasy points scored (decimal)
  stats: json('stats'), // Raw ESPN stats for the week
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Participants/Users table
export const participants = fantasyPlayoffsSchema.table('participants', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email'),
  auth0Id: text('auth0_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Leagues - one per competition (e.g. "2025 Playoffs", "2026 Knockout")
export const LEAGUE_TYPES = ['classic', 'knockout'] as const;
export type LeagueType = (typeof LEAGUE_TYPES)[number];
export const LEAGUE_STATUSES = ['open', 'locked', 'drafting', 'in_season', 'complete'] as const;
export type LeagueStatus = (typeof LEAGUE_STATUSES)[number];

export type LeagueSettings = {
  totalRounds?: number; // draft rounds (until roster slots are defined)
  // Knockout only
  pickHours?: number; // slow-draft clock per pick
  waiverBudget?: number; // FAAB dollars per team
  waiverDeadline?: { dow: number; time: string; tz: string }; // dow 0=Sun; default Wed 19:00 America/Chicago
  rosterSlots?: Record<string, number> | null; // null = the default knockout roster
  sleep?: { start: string; end: string }; // draft clock paused overnight (league time zone), default 22:00–07:00
};

export const leagues = fantasyPlayoffsSchema.table('leagues', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  seasonYear: integer('season_year').notNull(),
  type: text('type').$type<LeagueType>().notNull().default('classic'),
  status: text('status').$type<LeagueStatus>().notNull().default('open'),
  commissionerAuth0Id: text('commissioner_auth0_id'),
  settings: json('settings').$type<LeagueSettings>().notNull().default({}),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// League members - a participant's team in one league
export const leagueMembers = fantasyPlayoffsSchema.table('league_members', {
  id: serial('id').primaryKey(),
  leagueId: integer('league_id')
    .notNull()
    .references(() => leagues.id, { onDelete: 'cascade' }),
  participantId: integer('participant_id')
    .notNull()
    .references(() => participants.id, { onDelete: 'cascade' }),
  teamName: text('team_name'),
  eliminatedWeek: integer('eliminated_week'), // knockout: playoff week the team was cut
  waiverBudgetRemaining: integer('waiver_budget_remaining'), // knockout: FAAB left
  joinedAt: timestamp('joined_at').defaultNow().notNull(),
}, (t) => [unique('league_members_league_participant').on(t.leagueId, t.participantId)]);

// Seasons table - a participant's roster container in one league (year kept for the scoring queries)
export const seasons = fantasyPlayoffsSchema.table('seasons', {
  id: serial('id').primaryKey(),
  participantId: integer('participant_id')
    .notNull()
    .references(() => participants.id, { onDelete: 'cascade' }),
  leagueId: integer('league_id').references(() => leagues.id, { onDelete: 'cascade' }),
  year: integer('year').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Roster entries table
export const rosterEntries = fantasyPlayoffsSchema.table('roster_entries', {
  id: serial('id').primaryKey(),
  participantId: integer('participant_id')
    .notNull()
    .references(() => participants.id, { onDelete: 'cascade' }),
  seasonId: integer('season_id')
    .notNull()
    .references(() => seasons.id, { onDelete: 'cascade' }),
  playerId: integer('player_id')
    .references(() => players.id, { onDelete: 'set null' }),
  playerName: text('player_name').notNull(), // Denormalized for display
  position: text('position'),
  team: text('team'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Weekly scores table (5 weeks: Wild Card, Divisional, Conference, Pro Bowl, Super Bowl)
export const weeklyScores = fantasyPlayoffsSchema.table('weekly_scores', {
  id: serial('id').primaryKey(),
  rosterEntryId: integer('roster_entry_id')
    .notNull()
    .references(() => rosterEntries.id, { onDelete: 'cascade' }),
  week: integer('week').notNull(), // 1-5 for playoff weeks
  points: real('points').notNull().default(0),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Season/playoff configuration
export const seasonConfig = fantasyPlayoffsSchema.table('season_config', {
  id: serial('id').primaryKey(),
  currentWeek: integer('current_week').notNull().default(1),
  seasonYear: integer('season_year').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  startDate: timestamp('start_date').notNull(),
  endDate: timestamp('end_date').notNull(),
});

// Draft configuration and state
export const drafts = fantasyPlayoffsSchema.table('drafts', {
  id: serial('id').primaryKey(),
  leagueId: integer('league_id').references(() => leagues.id, { onDelete: 'cascade' }),
  seasonYear: integer('season_year').notNull(),
  totalRounds: integer('total_rounds').notNull(),
  currentRound: integer('current_round').notNull().default(1),
  currentPick: integer('current_pick').notNull().default(1),
  isComplete: boolean('is_complete').notNull().default(false),
  pickDeadline: timestamp('pick_deadline'), // knockout slow draft: when the current pick's clock runs out
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Draft order - one entry per participant with their draft position
export const draftOrder = fantasyPlayoffsSchema.table('draft_order', {
  id: serial('id').primaryKey(),
  draftId: integer('draft_id')
    .notNull()
    .references(() => drafts.id, { onDelete: 'cascade' }),
  participantId: integer('participant_id')
    .notNull()
    .references(() => participants.id, { onDelete: 'cascade' }),
  pickOrder: integer('pick_order').notNull(), // 1-based position in draft order
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Draft picks - record of each pick made
export const draftPicks = fantasyPlayoffsSchema.table('draft_picks', {
  id: serial('id').primaryKey(),
  draftId: integer('draft_id')
    .notNull()
    .references(() => drafts.id, { onDelete: 'cascade' }),
  participantId: integer('participant_id')
    .notNull()
    .references(() => participants.id, { onDelete: 'cascade' }),
  playerId: integer('player_id')
    .notNull()
    .references(() => players.id, { onDelete: 'cascade' }),
  round: integer('round').notNull(),
  pickNumber: integer('pick_number').notNull(), // Overall pick number
  pickedAt: timestamp('picked_at').defaultNow().notNull(),
});

// NFL playoff games (from ESPN), for lineup locks and knowing when a week is over
export const nflGames = fantasyPlayoffsSchema.table('nfl_games', {
  id: serial('id').primaryKey(),
  espnId: text('espn_id').notNull().unique(),
  season: integer('season').notNull(),
  week: integer('week').notNull(), // NFL week: 19 Wild Card ... 23 Super Bowl
  homeTeam: text('home_team').notNull(),
  awayTeam: text('away_team').notNull(),
  kickoff: timestamp('kickoff', { withTimezone: true }).notNull(),
  completed: boolean('completed').notNull().default(false),
  status: text('status'),
  winner: text('winner'), // winning team's abbreviation once final
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Knockout weekly lineups: one row per filled starting slot
export const lineups = fantasyPlayoffsSchema.table('lineups', {
  id: serial('id').primaryKey(),
  leagueId: integer('league_id').notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  participantId: integer('participant_id').notNull().references(() => participants.id, { onDelete: 'cascade' }),
  week: integer('week').notNull(),
  slot: text('slot').notNull(), // QB, RB, WR, TE, FLEX1, FLEX2
  playerId: integer('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  unique('lineups_team_week_slot').on(t.leagueId, t.participantId, t.week, t.slot),
  unique('lineups_team_week_player').on(t.leagueId, t.participantId, t.week, t.playerId),
]);

// Knockout: a finalized week (scores and who was cut)
export const leagueWeeks = fantasyPlayoffsSchema.table('league_weeks', {
  id: serial('id').primaryKey(),
  leagueId: integer('league_id').notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  week: integer('week').notNull(),
  finalizedAt: timestamp('finalized_at', { withTimezone: true }).defaultNow().notNull(),
  eliminatedParticipantId: integer('eliminated_participant_id').references(() => participants.id, { onDelete: 'set null' }),
  scores: json('scores').$type<{ participantId: number; points: number; seasonTotal: number }[]>(),
  note: text('note'),
}, (t) => [unique('league_weeks_league_week').on(t.leagueId, t.week)]);

// Knockout: players released by a cut sit on waivers until clears_at, then become free agents
export const waiverPlayers = fantasyPlayoffsSchema.table('waiver_players', {
  id: serial('id').primaryKey(),
  leagueId: integer('league_id').notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  playerId: integer('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
  releasedWeek: integer('released_week').notNull(),
  clearsAt: timestamp('clears_at', { withTimezone: true }).notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
}, (t) => [unique('waiver_players_league_player_week').on(t.leagueId, t.playerId, t.releasedWeek)]);

// Knockout: sealed FAAB bids on waiver players
export const WAIVER_CLAIM_STATUSES = ['pending', 'won', 'lost', 'invalid', 'cancelled'] as const;
export const waiverClaims = fantasyPlayoffsSchema.table('waiver_claims', {
  id: serial('id').primaryKey(),
  leagueId: integer('league_id').notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  participantId: integer('participant_id').notNull().references(() => participants.id, { onDelete: 'cascade' }),
  waiverPlayerId: integer('waiver_player_id').notNull().references(() => waiverPlayers.id, { onDelete: 'cascade' }),
  bid: integer('bid').notNull(),
  dropPlayerId: integer('drop_player_id').references(() => players.id, { onDelete: 'set null' }),
  status: text('status').$type<(typeof WAIVER_CLAIM_STATUSES)[number]>().notNull().default('pending'),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
}, (t) => [unique('waiver_claims_team_player').on(t.participantId, t.waiverPlayerId)]);

// Knockout: every roster move (draft excluded), for the league's activity log
export const transactions = fantasyPlayoffsSchema.table('transactions', {
  id: serial('id').primaryKey(),
  leagueId: integer('league_id').notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  participantId: integer('participant_id').references(() => participants.id, { onDelete: 'set null' }),
  kind: text('kind').notNull(), // 'waiver' | 'free_agent' | 'drop' | 'cut'
  playerId: integer('player_id').references(() => players.id, { onDelete: 'set null' }),
  dropPlayerId: integer('drop_player_id').references(() => players.id, { onDelete: 'set null' }),
  bid: integer('bid'),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export type NflGame = typeof nflGames.$inferSelect;
export type League = typeof leagues.$inferSelect;
export type LeagueMember = typeof leagueMembers.$inferSelect;

export type Participant = typeof participants.$inferSelect;
export type NewParticipant = typeof participants.$inferInsert;

export type Season = typeof seasons.$inferSelect;
export type NewSeason = typeof seasons.$inferInsert;

export type Player = typeof players.$inferSelect;
export type NewPlayer = typeof players.$inferInsert;

export type RosterEntry = typeof rosterEntries.$inferSelect;
export type NewRosterEntry = typeof rosterEntries.$inferInsert;

export type WeeklyScore = typeof weeklyScores.$inferSelect;
export type NewWeeklyScore = typeof weeklyScores.$inferInsert;

export type SeasonConfig = typeof seasonConfig.$inferSelect;
export type NewSeasonConfig = typeof seasonConfig.$inferInsert;

export type Draft = typeof drafts.$inferSelect;
export type NewDraft = typeof drafts.$inferInsert;

export type DraftOrder = typeof draftOrder.$inferSelect;
export type NewDraftOrder = typeof draftOrder.$inferInsert;

export type DraftPick = typeof draftPicks.$inferSelect;
export type NewDraftPick = typeof draftPicks.$inferInsert;
