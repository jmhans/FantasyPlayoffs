-- Knockout season: playoff schedule, lineups, finalized weeks, waivers, transactions. Safe to re-run (see 0009).
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."league_weeks" (
	"id" serial PRIMARY KEY NOT NULL,
	"league_id" integer NOT NULL,
	"week" integer NOT NULL,
	"finalized_at" timestamp with time zone DEFAULT now() NOT NULL,
	"eliminated_participant_id" integer,
	"scores" json,
	"note" text,
	CONSTRAINT "league_weeks_league_week" UNIQUE("league_id","week")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."lineups" (
	"id" serial PRIMARY KEY NOT NULL,
	"league_id" integer NOT NULL,
	"participant_id" integer NOT NULL,
	"week" integer NOT NULL,
	"slot" text NOT NULL,
	"player_id" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lineups_team_week_slot" UNIQUE("league_id","participant_id","week","slot"),
	CONSTRAINT "lineups_team_week_player" UNIQUE("league_id","participant_id","week","player_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."nfl_games" (
	"id" serial PRIMARY KEY NOT NULL,
	"espn_id" text NOT NULL,
	"season" integer NOT NULL,
	"week" integer NOT NULL,
	"home_team" text NOT NULL,
	"away_team" text NOT NULL,
	"kickoff" timestamp with time zone NOT NULL,
	"completed" boolean DEFAULT false NOT NULL,
	"status" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nfl_games_espn_id_unique" UNIQUE("espn_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"league_id" integer NOT NULL,
	"participant_id" integer,
	"kind" text NOT NULL,
	"player_id" integer,
	"drop_player_id" integer,
	"bid" integer,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."waiver_claims" (
	"id" serial PRIMARY KEY NOT NULL,
	"league_id" integer NOT NULL,
	"participant_id" integer NOT NULL,
	"waiver_player_id" integer NOT NULL,
	"bid" integer NOT NULL,
	"drop_player_id" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "waiver_claims_team_player" UNIQUE("participant_id","waiver_player_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."waiver_players" (
	"id" serial PRIMARY KEY NOT NULL,
	"league_id" integer NOT NULL,
	"player_id" integer NOT NULL,
	"released_week" integer NOT NULL,
	"clears_at" timestamp with time zone NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "waiver_players_league_player_week" UNIQUE("league_id","player_id","released_week")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."league_weeks" ADD CONSTRAINT "league_weeks_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."league_weeks" ADD CONSTRAINT "league_weeks_eliminated_participant_id_participants_id_fk" FOREIGN KEY ("eliminated_participant_id") REFERENCES "fantasy_playoffs"."participants"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."lineups" ADD CONSTRAINT "lineups_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."lineups" ADD CONSTRAINT "lineups_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "fantasy_playoffs"."participants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."lineups" ADD CONSTRAINT "lineups_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "fantasy_playoffs"."players"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."transactions" ADD CONSTRAINT "transactions_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."transactions" ADD CONSTRAINT "transactions_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "fantasy_playoffs"."participants"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."transactions" ADD CONSTRAINT "transactions_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "fantasy_playoffs"."players"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."transactions" ADD CONSTRAINT "transactions_drop_player_id_players_id_fk" FOREIGN KEY ("drop_player_id") REFERENCES "fantasy_playoffs"."players"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."waiver_claims" ADD CONSTRAINT "waiver_claims_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."waiver_claims" ADD CONSTRAINT "waiver_claims_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "fantasy_playoffs"."participants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."waiver_claims" ADD CONSTRAINT "waiver_claims_waiver_player_id_waiver_players_id_fk" FOREIGN KEY ("waiver_player_id") REFERENCES "fantasy_playoffs"."waiver_players"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."waiver_claims" ADD CONSTRAINT "waiver_claims_drop_player_id_players_id_fk" FOREIGN KEY ("drop_player_id") REFERENCES "fantasy_playoffs"."players"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."waiver_players" ADD CONSTRAINT "waiver_players_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."waiver_players" ADD CONSTRAINT "waiver_players_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "fantasy_playoffs"."players"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;