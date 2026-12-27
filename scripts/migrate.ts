/**
 * Applies the migrations in ./drizzle to the database in POSTGRES_URL.
 *
 *   npm run db:migrate          → the database in .env.local (dev). Run this after db:generate.
 *   (Vercel build, see "build") → runs only for a Production deploy, i.e. after a merge to main.
 *                                 Preview builds skip it, so a pull request never touches prod.
 *
 * History lives in fantasy_playoffs.__drizzle_migrations. The Neon databases this app uses also
 * hold other apps' schemas, and drizzle.__drizzle_migrations there belongs to another app: drizzle
 * applies only migrations newer than the newest row in its table, so sharing it would silently
 * skip this app's migrations.
 *
 * Migrations 0000–0008 were applied before this history existed (by db:push / db:migrate:prod). On
 * the first run, if the 0008 schema is present, they are recorded as applied rather than re-run.
 */
import { config } from 'dotenv';
import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { migrate } from 'drizzle-orm/neon-http/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';

const MIGRATIONS_SCHEMA = 'fantasy_playoffs';
const MIGRATIONS_TABLE = '__drizzle_migrations';
const BASELINE_COUNT = 9; // 0000 … 0008
const PROD_HOST_PREFIX = 'ep-autumn-wave';

const onlyOnProductionDeploy = process.argv.includes('--vercel-build');

if (onlyOnProductionDeploy && process.env.VERCEL_ENV !== 'production') {
  console.log(`[migrate] Skipped: VERCEL_ENV=${process.env.VERCEL_ENV ?? '(not on Vercel)'} — migrations run only on Production deploys.`);
  process.exit(0);
}

if (!process.env.VERCEL) {
  config({ path: '.env.local', quiet: true });
}

const url = process.env.POSTGRES_URL;
if (!url) {
  console.error('[migrate] POSTGRES_URL is not set.');
  process.exit(1);
}
const host = new URL(url).hostname;
if (!process.env.VERCEL && host.startsWith(PROD_HOST_PREFIX)) {
  console.error('[migrate] Refusing to migrate the production database from this machine.');
  process.exit(1);
}

const table = `"${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}"`;

async function main() {
  const sql = neon(url!);
  console.log(`[migrate] Database host: ${host}`);

  await sql.query(`CREATE SCHEMA IF NOT EXISTS "${MIGRATIONS_SCHEMA}"`);
  await sql.query(`CREATE TABLE IF NOT EXISTS ${table} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`);

  const [{ n }] = (await sql.query(`SELECT COUNT(*)::int AS n FROM ${table}`)) as { n: number }[];
  if (n === 0) {
    const [{ hasPlayers, hasBaseline }] = (await sql.query(`
      SELECT to_regclass('fantasy_playoffs.players') IS NOT NULL AS "hasPlayers",
             EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'fantasy_playoffs' AND table_name = 'players'
                       AND column_name = 'is_draft_eligible') AS "hasBaseline"`)) as {
      hasPlayers: boolean;
      hasBaseline: boolean;
    }[];
    if (hasBaseline) {
      const baseline = readMigrationFiles({ migrationsFolder: 'drizzle' }).slice(0, BASELINE_COUNT);
      for (const m of baseline) {
        await sql.query(`INSERT INTO ${table} (hash, created_at) VALUES ($1, $2)`, [m.hash, m.folderMillis]);
      }
      console.log(`[migrate] Started this app's own history: recorded ${baseline.length} earlier migration(s) as applied.`);
    } else if (hasPlayers) {
      throw new Error(
        'fantasy_playoffs exists but is older than migration 0008 (players.is_draft_eligible missing). ' +
          'Bring it up to 0008 by hand before running migrations.',
      );
    }
  }

  await migrate(drizzle(sql), {
    migrationsFolder: 'drizzle',
    migrationsSchema: MIGRATIONS_SCHEMA,
    migrationsTable: MIGRATIONS_TABLE,
  });

  const [last] = (await sql.query(`SELECT created_at FROM ${table} ORDER BY created_at DESC LIMIT 1`)) as {
    created_at: string;
  }[];
  console.log(`[migrate] Up to date (latest applied migration: ${last?.created_at ?? 'none'}).`);
}

main().catch((error) => {
  console.error('[migrate] Failed:', error);
  process.exit(1);
});
