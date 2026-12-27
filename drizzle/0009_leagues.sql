-- Leagues. Every statement is safe to re-run: the neon-http migrator applies statements one by one
-- and records the migration only at the end, so a failure part-way must not block a retry.
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."leagues" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"season_year" integer NOT NULL,
	"type" text DEFAULT 'classic' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"commissioner_auth0_id" text,
	"settings" json DEFAULT '{}'::json NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fantasy_playoffs"."league_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"league_id" integer NOT NULL,
	"participant_id" integer NOT NULL,
	"team_name" text,
	"eliminated_week" integer,
	"waiver_budget_remaining" integer,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "league_members_league_participant" UNIQUE("league_id","participant_id")
);
--> statement-breakpoint
ALTER TABLE "fantasy_playoffs"."drafts" ADD COLUMN IF NOT EXISTS "league_id" integer;--> statement-breakpoint
ALTER TABLE "fantasy_playoffs"."drafts" ADD COLUMN IF NOT EXISTS "pick_deadline" timestamp;--> statement-breakpoint
ALTER TABLE "fantasy_playoffs"."seasons" ADD COLUMN IF NOT EXISTS "league_id" integer;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."leagues" ADD CONSTRAINT "leagues_type_check" CHECK ("type" IN ('classic', 'knockout'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."leagues" ADD CONSTRAINT "leagues_status_check" CHECK ("status" IN ('open', 'locked', 'drafting', 'in_season', 'complete'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."league_members" ADD CONSTRAINT "league_members_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."league_members" ADD CONSTRAINT "league_members_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "fantasy_playoffs"."participants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."drafts" ADD CONSTRAINT "drafts_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "fantasy_playoffs"."seasons" ADD CONSTRAINT "seasons_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "fantasy_playoffs"."leagues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
-- Backfill: each year that already has a draft becomes a completed classic league "<year> Playoffs".
INSERT INTO "fantasy_playoffs"."leagues" ("name", "season_year", "type", "status", "settings")
SELECT d.season_year || ' Playoffs', d.season_year, 'classic', 'complete', json_build_object('totalRounds', MAX(d.total_rounds))
FROM "fantasy_playoffs"."drafts" d
WHERE NOT EXISTS (SELECT 1 FROM "fantasy_playoffs"."leagues" l WHERE l.season_year = d.season_year)
GROUP BY d.season_year;--> statement-breakpoint
UPDATE "fantasy_playoffs"."drafts" d SET "league_id" = l.id
FROM "fantasy_playoffs"."leagues" l
WHERE d.league_id IS NULL AND l.type = 'classic' AND l.name = d.season_year || ' Playoffs' AND l.season_year = d.season_year;--> statement-breakpoint
UPDATE "fantasy_playoffs"."seasons" s SET "league_id" = l.id
FROM "fantasy_playoffs"."leagues" l
WHERE s.league_id IS NULL AND l.type = 'classic' AND l.name = s.year || ' Playoffs' AND l.season_year = s.year;--> statement-breakpoint
INSERT INTO "fantasy_playoffs"."league_members" ("league_id", "participant_id")
SELECT DISTINCT d.league_id, o.participant_id
FROM "fantasy_playoffs"."draft_order" o JOIN "fantasy_playoffs"."drafts" d ON d.id = o.draft_id
WHERE d.league_id IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "fantasy_playoffs"."league_members" ("league_id", "participant_id")
SELECT DISTINCT s.league_id, s.participant_id
FROM "fantasy_playoffs"."seasons" s
WHERE s.league_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM "fantasy_playoffs"."roster_entries" r WHERE r.season_id = s.id)
ON CONFLICT DO NOTHING;
