'use client';

import { useCallback, useEffect, useState } from 'react';
import { breakTie, getLeagueActivity } from '@/app/lib/waiver-actions';

type Activity = Awaited<ReturnType<typeof getLeagueActivity>>;

const pts = (n: number) => n.toFixed(2);
const MOVE_LABEL: Record<string, string> = { waiver: 'claimed', free_agent: 'added', drop: 'dropped', cut: '' };

/** Knockout results: each finalized week (scores, who was cut, ties to break) and recent moves. */
export function KnockoutActivity({ leagueId }: { leagueId: number }) {
  const [data, setData] = useState<Activity | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => getLeagueActivity(leagueId).then(setData), [leagueId]);
  useEffect(() => {
    load();
  }, [load]);

  if (!data || (data.weeks.length === 0 && data.moves.length === 0)) return null;

  return (
    <section className="mt-6 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5">
      <h2 className="text-lg font-semibold dark:text-white">Results</h2>
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}

      <div className="mt-3 grid gap-4 md:grid-cols-2">
        {[...data.weeks].reverse().map((w) => (
          <div key={w.week} className="rounded-md border border-gray-100 dark:border-gray-700 p-3">
            <p className="font-medium text-gray-900 dark:text-white">{w.label}</p>
            {w.champions.length > 0 && (
              <p className="text-sm font-semibold text-green-700">🏆 {w.champions.length > 1 ? 'Co-champions' : 'Champion'}: {w.champions.join(' & ')}</p>
            )}
            {w.eliminated && <p className="text-sm text-red-700">Cut: {w.eliminated}</p>}
            {!w.eliminated && w.tiedTeams.length > 0 && (
              <div className="mt-1 text-sm text-amber-800">
                Tied for last on points and season total.{' '}
                {data.canManage ? (
                  <span>
                    Cut:{' '}
                    {w.tiedTeams.map((t) => (
                      <button key={t.participantId} className="mr-2 text-red-700 underline"
                        onClick={async () => {
                          if (!confirm(`Knock out ${t.name}?`)) return;
                          const r = await breakTie(leagueId, w.week, t.participantId);
                          if ('error' in r) setError(r.error ?? 'Failed');
                          load();
                        }}>
                        {t.name}
                      </button>
                    ))}
                  </span>
                ) : (
                  'The commissioner will decide.'
                )}
              </div>
            )}
            <ol className="mt-2 space-y-0.5 text-sm">
              {w.scores.map((s) => (
                <li key={s.participantId} className="flex justify-between text-gray-700 dark:text-gray-200">
                  <span>{s.name}</span>
                  <span className="tabular-nums">{pts(s.points)} <span className="text-gray-400">({pts(s.seasonTotal)})</span></span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>

      {data.moves.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-semibold text-gray-700 dark:text-gray-200">Recent moves</h3>
          <ul className="mt-2 space-y-1 text-sm text-gray-700 dark:text-gray-200">
            {data.moves.map((m) => (
              <li key={m.id}>
                <span className="text-gray-400">{new Date(m.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>{' '}
                {m.kind === 'cut' ? (
                  <span className="text-red-700">{m.note}</span>
                ) : (
                  <>
                    <span className="font-medium">{m.team}</span> {MOVE_LABEL[m.kind]} {m.added ?? m.dropped}
                    {m.kind === 'waiver' && ` for $${m.bid}`}
                    {m.kind !== 'drop' && m.dropped && `, dropped ${m.dropped}`}
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
