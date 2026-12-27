# Fantasy Playoffs

A Fantasy Football Playoff Challenge application built with Next.js 15, PostgreSQL, Drizzle ORM, and Auth0.

## Features

- **Leagues**: each competition is a league with a type — **Classic** (draft once, most points wins) or **Knockout** (slow draft with a pick clock; lowest weekly score is cut; FAAB waivers). See [Leagues](#leagues).
- **Standings**: per league, with a league picker on the home page
- **Roster Management**: View detailed rosters with weekly scoring (4-week playoff period)
- **Auth0 Authentication**: Secure user authentication
- **Responsive Design**: Mobile-first design with Tailwind CSS
- **PostgreSQL + Drizzle**: Type-safe database interactions

## Getting Started

### Prerequisites

- Node.js 20.12.0 or higher
- PostgreSQL database (Vercel Postgres recommended)
- Auth0 account

### Installation

1. Clone the repository and navigate to the project:

```bash
cd FantasyPlayoffs
```

2. Install dependencies:

```bash
npm install
```

3. Set up environment variables:

Create a `.env.local` file based on `.env.example` and fill in your credentials:

```bash
cp .env.example .env.local
```

4. Set up the database (the dev database in `.env.local`):

```bash
npm run db:migrate
```

5. Run the development server:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to see the application.

## Database Schema

The application uses the following main tables:

- **leagues**: one per competition — name, season year, type (`classic` | `knockout`), status (`open` → `locked` → `drafting` → `in_season` → `complete`), commissioner, settings (draft rounds; knockout pick clock, waiver budget and deadline)
- **league_members**: a participant's team in a league (team name; knockout elimination week and waiver budget)
- **participants**: one per login (created the first time someone joins a league)
- **seasons**: a participant's roster in one league (`league_id`; `year` is kept for the scoring queries)
- **drafts / draft_order / draft_picks**: one snake draft per league
- **roster_entries**: Player entries for each participant's roster
- **weekly_scores**: Weekly scoring data (weeks 1-4) for each roster entry
- **season_config**: Configuration for the current playoff season

## Scripts

- `npm run dev` - Start development server
- `npm run build` - Build for production
- `npm run start` - Start production server
- `npm run lint` - Run ESLint
- `npm run db:generate` - Generate a migration from schema changes (then make it safe to re-run: `IF NOT EXISTS`, `DO $$ … EXCEPTION WHEN duplicate_object`)
- `npm run db:migrate` - Apply migrations to the dev database in `.env.local` (refuses the production host)
- `npm run db:studio` - Open Drizzle Studio

## Leagues

1. A site admin (`fpf_admin` role) opens **Leagues → Create league**, picks a name, season and type, and sets the draft rounds (Knockout also: pick clock, waiver budget, waiver day/time — default 2 h, $100, Wednesday 7:00 pm CT). The creator is the commissioner.
2. The league is open: any logged-in user joins from its page with a team name. Members can leave while it's open.
   The commissioner can also **add a team** for anyone: pick from every site login (needs Auth0 user lookup, below), or add a name only — that person claims the team from the standings page after logging in.
3. The commissioner closes signups, then **Start draft** — random order of the members, snake rounds. Knockout drafts show a pick clock. The commissioner can pick for any team, restart or delete the draft until the season starts.
4. When the last pick is made the league moves to *in season*; standings are on the home page (`/?league=<id>`).

### Knockout rules (as built)

- **Roster:** QB, RB, WR, TE, 2 FLEX (RB/WR/TE), 4 bench — 10 draft rounds. Only QB/RB/WR/TE are draftable; no position limits.
- **Draft clock:** each pick gets the league's pick hours (default 2) of *awake* time — the clock pauses 10 pm–7 am US Central. Anyone may still pick overnight. When a clock runs out the system autopicks: an empty starting slot first, then best available (projection, last season's average, name).
- **Lineups:** each week a team starts QB, RB, WR, TE and 2 FLEX; only starters score. Each player locks at his own game's kickoff. A team that never sets a lineup gets last week's starters, then its best players.
- **Weekly cut:** Tuesday 6:00 am CT after a week's last game is final, stats are synced and the lowest starter score is knocked out. Tie: lower season total goes; still tied, the commissioner picks on the league page. Weeks: Wild Card, Divisional, Conference, Super Bowl (the Pro Bowl week is skipped).
- **Champion:** nobody is cut in Super Bowl week; the highest Super Bowl-week starter score wins (tie: higher season total; still tied, co-champions).
- **Waivers:** every unrostered player goes on waivers when his NFL team's game kicks off, and a cut team's players go on waivers at the cut. They clear at the last Wednesday 7 pm CT before the next round kicks off: normally that same week's Wednesday; after the Conference round, the Wednesday before the Super Bowl (nothing processes in the off week). Sealed bids from the league's budget (default $100, $0 allowed); highest wins, equal bids go to the earliest. A full roster must name a drop. Players who clear unclaimed, players dropped before their team plays, and players whose team hasn't kicked off yet are free agents: first come, first served for $0.
- **Who can be picked up:** only players on NFL teams still in the playoffs: the draft-eligible teams (so set eligibility to the 14 playoff teams, bye teams included, before the draft) minus every team that has lost a playoff game.

### Scheduler

The draft clock, the Tuesday cut and Wednesday waivers run from `/api/cron/knockout`, which a GitHub Actions workflow (`.github/workflows/knockout-cron.yml`) calls every 10 minutes. (The draft board also runs due autopicks whenever someone has it open.) Setup, once:

1. Make a long random secret. Add it in Vercel (Production) as `CRON_SECRET`.
2. In GitHub → repo Settings → Secrets and variables → Actions: secret `CRON_SECRET` (same value) and variable `APP_URL` = `https://fantasyplayofffootball.vercel.app`.
3. Scheduled workflows only run from the default branch, so this starts once merged to `main`. Run it by hand from the Actions tab to check (it should return `{"ok":true,...}`).

### Auth0 user lookup (for "Add a team")

The commissioner's people picker lists every Auth0 user through the Management API. Without this it falls back to people already in this app.

1. Auth0 → Applications → **Create Application** → *Machine to Machine*, e.g. "FantasyPlayoffs user lookup".
2. Authorize it for **Auth0 Management API** with only the `read:users` scope.
3. Put its Client ID and Secret in `.env.local` and in Vercel (Production and Preview) as `AUTH0_MGMT_CLIENT_ID` and `AUTH0_MGMT_CLIENT_SECRET`.

## Deployment and migrations

Vercel builds run `scripts/migrate.ts --vercel-build`, which applies migrations **only on Production deploys** (a merge to `main`). Preview builds and local runs never touch production. Locally, `npm run db:migrate` targets the dev database only.

Migration history is in `fantasy_playoffs.__drizzle_migrations` — not `drizzle.__drizzle_migrations`, which belongs to another app on the same Neon databases. The first run records 0000–0008 as already applied (they predate this table).

No local script reaches production. When you need fresh data locally, reset the dev branch from production in Neon. (`scripts/migrate-prod.ts`, `copy-players-to-prod.ts` and `copy-prod-to-dev.ts` are retired; `POSTGRES_URL_PROD` can come out of `.env.local`.)

## Tech Stack

- **Framework**: Next.js 15
- **UI**: React 19, Tailwind CSS
- **Database**: PostgreSQL with Drizzle ORM
- **Authentication**: Auth0
- **Deployment**: Vercel

## Future Features

- Draft interface for roster selection
- Real-time score updates
- Player statistics integration
- Mobile app support

## License

MIT
