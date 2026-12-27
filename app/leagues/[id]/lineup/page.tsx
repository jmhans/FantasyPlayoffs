'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { getLineup, setLineupSlot } from '@/app/lib/lineup-actions';
import { slotAccepts } from '@/app/lib/knockout/rules';
import TeamName from '@/app/ui/team-name';

type LineupData = Exclude<Awaited<ReturnType<typeof getLineup>>, { error: string }>;

const select = 'w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900 disabled:bg-gray-100';
const pts = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

export default function LineupPage() {
  const params = useParams();
  const leagueId = parseInt(params.id as string);
  const [data, setData] = useState<LineupData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (team?: number, week?: number) => {
      const r = await getLineup(leagueId, team, week);
      if ('error' in r) setError(r.error ?? 'Failed to load lineup');
      else {
        setData(r);
        window.history.replaceState(null, '', `/leagues/${leagueId}/lineup?team=${r.team.participantId}&week=${r.week}`);
      }
    },
    [leagueId],
  );

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const team = parseInt(q.get('team') ?? '');
    const week = parseInt(q.get('week') ?? '');
    load(Number.isNaN(team) ? undefined : team, Number.isNaN(week) ? undefined : week);
  }, [load]);

  async function choose(slot: string, value: string) {
    if (!data) return;
    setBusy(true);
    setError(null);
    const r = await setLineupSlot(leagueId, data.team.participantId, data.week, slot, value ? parseInt(value) : null);
    if ('error' in r) setError(r.error ?? 'Could not change the lineup');
    await load(data.team.participantId, data.week);
    setBusy(false);
  }

  if (!data) {
    return <main className="p-6 text-gray-500">{error ?? 'Loading…'}</main>;
  }

  const everyone = [...data.starters.flatMap((s) => (s.player ? [s.player] : [])), ...data.bench];

  return (
    <main className="flex flex-col p-6 bg-white dark:bg-gray-900">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Link href={`/leagues/${leagueId}`} className="text-sm text-blue-600">← {data.league.name}</Link>
          <TeamName
            key={data.team.participantId}
            leagueId={leagueId}
            participantId={data.team.participantId}
            name={data.team.name}
            canRename={data.team.canRename}
            onRenamed={() => load(data.team.participantId, data.week)}
          />
          {data.team.eliminatedWeek && (
            <p className="mt-1 text-sm text-red-700">Knocked out after the {data.weeks.find((w) => w.week === data.team.eliminatedWeek)?.label} round.</p>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <select aria-label="Team" className={`${select} w-auto`} value={data.team.participantId}
          onChange={(e) => load(parseInt(e.target.value), data.week)}>
          {data.teams.map((t) => (
            <option key={t.participantId} value={t.participantId}>{t.name}{t.eliminatedWeek ? ' (out)' : ''}</option>
          ))}
        </select>
        <select aria-label="Week" className={`${select} w-auto`} value={data.week}
          onChange={(e) => load(data.team.participantId, parseInt(e.target.value))}>
          {data.weeks.map((w) => (
            <option key={w.week} value={w.week}>{w.label}{w.week === data.currentWeek ? ' (this week)' : ''}</option>
          ))}
        </select>
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {data.league.status !== 'in_season' && data.league.status !== 'complete' && (
        <p className="mt-4 text-sm text-gray-600 dark:text-gray-300">Lineups open once the draft is complete.</p>
      )}

      <section className="mt-6 max-w-2xl rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold dark:text-white">Starters</h2>
          <p className="text-sm text-gray-600 dark:text-gray-300">Week total <span className="font-semibold">{pts(data.total)}</span></p>
        </div>
        <ul className="mt-3 space-y-2">
          {data.starters.map(({ slot, player }) => {
            const options = everyone.filter((p) => slotAccepts(slot, p.position) && (!p.locked || p.id === player?.id));
            return (
              <li key={slot} className="grid grid-cols-[4rem_1fr_4rem] items-center gap-3">
                <span className="text-xs font-semibold text-gray-500">{slot.replace(/(\d)$/, ' $1')}</span>
                {data.editable && !player?.locked ? (
                  <select className={select} disabled={busy} value={player?.id ?? ''} onChange={(e) => choose(slot, e.target.value)}>
                    <option value="">(empty)</option>
                    {options.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} · {p.position} {p.team}</option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm text-gray-900 dark:text-white">
                    {player ? <>{player.locked && '🔒 '}{player.name} <span className="text-gray-500">· {player.position} {player.team}</span></> : <span className="text-gray-400">(empty)</span>}
                  </span>
                )}
                <span className="text-right text-sm tabular-nums text-gray-900 dark:text-white">{player ? pts(player.points) : ''}</span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="mt-4 max-w-2xl rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
        <h2 className="text-lg font-semibold dark:text-white">Bench</h2>
        <ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-700">
          {data.bench.length === 0 && <li className="py-2 text-sm text-gray-500">Nobody on the bench.</li>}
          {data.bench.map((p) => (
            <li key={p.id} className="flex justify-between py-2 text-sm">
              <span className="text-gray-900 dark:text-white">{p.locked && '🔒 '}{p.name} <span className="text-gray-500">· {p.position} {p.team}</span></span>
              <span className="tabular-nums text-gray-500">{pts(p.points)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-gray-500">Only starters score. Each player locks when his game kicks off.</p>
      </section>
    </main>
  );
}
