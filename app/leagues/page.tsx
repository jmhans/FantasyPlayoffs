'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { lusitana } from '@/app/ui/fonts';
import HomeButton from '@/app/ui/home-button';
import UserDisplay from '@/app/ui/user-display';
import { getLeagues } from '@/app/lib/league-actions';
import { LeagueBadges } from '@/app/leagues/league-badges';

type LeaguesData = Awaited<ReturnType<typeof getLeagues>>;

export default function LeaguesPage() {
  const [data, setData] = useState<LeaguesData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getLeagues()
      .then(setData)
      .catch(() => setError('Failed to load leagues'));
  }, []);

  const byYear = new Map<number, LeaguesData['leagues']>();
  for (const league of data?.leagues ?? []) {
    byYear.set(league.seasonYear, [...(byYear.get(league.seasonYear) ?? []), league]);
  }

  return (
    <main className="flex min-h-screen flex-col p-6 bg-white dark:bg-gray-900">
      <div className="flex items-center justify-between gap-2">
        <h1 className={`${lusitana.className} text-3xl dark:text-white`}>Leagues</h1>
        <div className="flex items-center gap-2">
          {data?.viewer.isAdmin && (
            <Link
              href="/leagues/new"
              className="flex h-10 items-center rounded-lg bg-green-600 px-4 text-sm font-medium text-white hover:bg-green-500"
            >
              Create league
            </Link>
          )}
          <UserDisplay />
          <HomeButton className="border border-gray-200" />
        </div>
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 p-4 text-sm text-red-800">{error}</p>}
      {!data && !error && <p className="mt-6 text-gray-500">Loading…</p>}
      {data && data.leagues.length === 0 && <p className="mt-6 text-gray-500">No leagues yet.</p>}

      {[...byYear.entries()].map(([year, yearLeagues]) => (
        <section key={year} className="mt-6">
          <h2 className="text-lg font-semibold text-gray-700 dark:text-gray-200">{year} season</h2>
          <div className="mt-2 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {yearLeagues.map((league) => (
              <Link
                key={league.id}
                href={`/leagues/${league.id}`}
                className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 shadow-sm hover:border-blue-500"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-gray-900 dark:text-white">{league.name}</p>
                  {league.isMember && (
                    <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">Joined</span>
                  )}
                </div>
                <div className="mt-2">
                  <LeagueBadges type={league.type} status={league.status} />
                </div>
                <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                  {league.memberCount} team{league.memberCount === 1 ? '' : 's'}
                  {league.status === 'open' && !league.isMember && data?.viewer.loggedIn && ' · open to join'}
                </p>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </main>
  );
}
