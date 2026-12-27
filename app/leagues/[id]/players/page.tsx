'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { lusitana } from '@/app/ui/fonts';
import UserDisplay from '@/app/ui/user-display';
import { addFreeAgentPlayer, dropRosterPlayer, getMyClaimResults, getPlayerMarket, placeWaiverClaim, withdrawWaiverClaim } from '@/app/lib/waiver-actions';

type Market = Exclude<Awaited<ReturnType<typeof getPlayerMarket>>, { error: string }>;
type Available = Market['available'][number];

const input = 'rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900';
const when = (d: Date | string) => new Date(d).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

export default function PlayersPage() {
  const params = useParams();
  const leagueId = parseInt(params.id as string);
  const [data, setData] = useState<Market | null>(null);
  const [results, setResults] = useState<Awaited<ReturnType<typeof getMyClaimResults>>>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState('');
  const [show, setShow] = useState<'all' | 'waivers' | 'free'>('all');
  const [acting, setActing] = useState<Available | null>(null);
  const [bid, setBid] = useState(0);
  const [drop, setDrop] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await getPlayerMarket(leagueId);
    if ('error' in r) setError(r.error ?? 'Failed to load');
    else setData(r);
    setResults(await getMyClaimResults(leagueId));
  }, [leagueId]);

  useEffect(() => {
    load();
  }, [load]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.available ?? [])
      .filter((p) => (show === 'all' || p.status === show) && (!position || p.position === position) && (!q || p.name.toLowerCase().includes(q) || p.team.toLowerCase() === q))
      .sort((a, b) => (a.status === b.status ? 0 : a.status === 'waivers' ? -1 : 1))
      .slice(0, 100);
  }, [data, query, position, show]);

  const myClaims = (data?.available ?? []).filter((p) => p.myClaim);
  const me = data?.me;
  const full = !!me && me.roster.length >= me.rosterMax;

  async function act(fn: () => Promise<{ error: string } | { success: true }>, done: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    const r = await fn();
    if ('error' in r) setError(r.error);
    else {
      setMessage(done);
      setActing(null);
      setDrop('');
      setBid(0);
    }
    await load();
    setBusy(false);
  }

  if (!data) return <main className="p-6 text-gray-500">{error ?? 'Loading…'}</main>;
  const canMove = !!me?.alive && data.league.status === 'in_season';

  return (
    <main className="flex min-h-screen flex-col p-6 bg-white dark:bg-gray-900">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Link href={`/leagues/${leagueId}`} className="text-sm text-blue-600">← {data.league.name}</Link>
          <h1 className={`${lusitana.className} mt-1 text-3xl dark:text-white`}>Players</h1>
          {me && (
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
              Waiver budget <span className="font-semibold">${me.budget}</span> · Roster {me.roster.length}/{me.rosterMax}
              {!me.alive && ' · knocked out'}
            </p>
          )}
        </div>
        <UserDisplay />
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p className="mt-4 rounded-md bg-green-50 p-3 text-sm text-green-800">{message}</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <section className="lg:col-span-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
          <div className="flex flex-wrap gap-2">
            <input className={`${input} flex-1 min-w-40`} placeholder="Search name or team" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select className={input} value={position} onChange={(e) => setPosition(e.target.value)} aria-label="Position">
              <option value="">All positions</option>
              {['QB', 'RB', 'WR', 'TE'].map((p) => <option key={p}>{p}</option>)}
            </select>
            <select className={input} value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Status">
              <option value="all">Waivers + free agents</option>
              <option value="waivers">On waivers</option>
              <option value="free">Free agents</option>
            </select>
          </div>

          <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-700">
            {list.length === 0 && <li className="py-3 text-sm text-gray-500">No players match.</li>}
            {list.map((p) => (
              <li key={p.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm">
                    <span className="font-medium text-gray-900 dark:text-white">{p.locked && '🔒 '}{p.name}</span>
                    <span className="ml-2 text-gray-500">{p.position} · {p.team}</span>
                    {p.status === 'waivers' ? (
                      <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">Waivers until {when(p.clearsAt!)}</span>
                    ) : (
                      <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-800">Free agent</span>
                    )}
                    {p.myClaim && <span className="ml-2 text-xs text-blue-700">Your bid: ${p.myClaim.bid}</span>}
                  </div>
                  {canMove && !(p.status === 'free' && p.locked) && (
                    <button className="text-sm text-blue-600" onClick={() => { setActing(p); setBid(p.myClaim?.bid ?? 0); setDrop(p.myClaim?.dropPlayerId ? String(p.myClaim.dropPlayerId) : ''); }}>
                      {p.status === 'waivers' ? (p.myClaim ? 'Change bid' : 'Bid') : 'Add'}
                    </button>
                  )}
                </div>

                {acting?.id === p.id && me && (
                  <form
                    className="mt-2 flex flex-wrap items-end gap-2 rounded-md bg-gray-50 dark:bg-gray-700 p-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const dropId = drop ? parseInt(drop) : null;
                      if (p.status === 'waivers') act(() => placeWaiverClaim(leagueId, p.waiverPlayerId!, bid, dropId), `Bid of $${bid} placed on ${p.name}. Bids are sealed until waivers process.`);
                      else act(() => addFreeAgentPlayer(leagueId, p.id, dropId), `${p.name} added to your roster.`);
                    }}
                  >
                    {p.status === 'waivers' && (
                      <label className="text-xs text-gray-600 dark:text-gray-200">
                        Bid ($)
                        <input type="number" min={0} max={me.budget} className={`${input} block w-24`} value={bid} onChange={(e) => setBid(parseInt(e.target.value) || 0)} />
                      </label>
                    )}
                    <label className="text-xs text-gray-600 dark:text-gray-200">
                      Drop {full ? '(required: roster full)' : '(optional)'}
                      <select className={`${input} block`} value={drop} onChange={(e) => setDrop(e.target.value)} required={full}>
                        <option value="">{full ? 'Choose a player…' : 'Nobody'}</option>
                        {me.roster.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.position} {r.team}</option>)}
                      </select>
                    </label>
                    <button disabled={busy} className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-500 disabled:opacity-50">
                      {p.status === 'waivers' ? 'Place bid' : 'Add now'}
                    </button>
                    {p.myClaim && (
                      <button type="button" disabled={busy} className="text-sm text-red-600"
                        onClick={() => act(() => withdrawWaiverClaim(leagueId, p.waiverPlayerId!), 'Bid withdrawn.')}>Withdraw bid</button>
                    )}
                    <button type="button" className="text-sm text-gray-600 dark:text-gray-300" onClick={() => setActing(null)}>Cancel</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </section>

        <div className="space-y-6">
          {me && (
            <section className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
              <h2 className="font-semibold dark:text-white">My roster</h2>
              <ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-700">
                {me.roster.map((r) => (
                  <li key={r.id} className="flex items-center justify-between py-1.5 text-sm">
                    <span className="text-gray-900 dark:text-white">{r.name} <span className="text-gray-500">· {r.position} {r.team}</span></span>
                    {canMove && (
                      <button className="text-xs text-red-600" disabled={busy}
                        onClick={() => confirm(`Drop ${r.name}? He becomes a free agent right away.`) && act(() => dropRosterPlayer(leagueId, r.id), `${r.name} dropped.`)}>
                        Drop
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {myClaims.length > 0 && (
            <section className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
              <h2 className="font-semibold dark:text-white">My pending bids</h2>
              <ul className="mt-2 space-y-1 text-sm">
                {myClaims.map((p) => (
                  <li key={p.id} className="text-gray-900 dark:text-white">${p.myClaim!.bid} on {p.name} <span className="text-gray-500">(process {when(p.clearsAt!)})</span></li>
                ))}
              </ul>
            </section>
          )}
          {results.some((r) => r.status !== 'pending' && r.status !== 'cancelled') && (
            <section className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
              <h2 className="font-semibold dark:text-white">My waiver results</h2>
              <ul className="mt-2 space-y-1 text-sm">
                {results.filter((r) => r.status !== 'pending' && r.status !== 'cancelled').map((r) => (
                  <li key={r.id} className="text-gray-900 dark:text-white">
                    ${r.bid} on {r.player}: <span className={r.status === 'won' ? 'text-green-700' : 'text-gray-500'}>{r.status}</span>{r.note ? ` (${r.note})` : ''}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="text-xs text-gray-500">
            Cut teams&apos; players are on waivers until Wednesday evening: sealed bids, highest wins, ties go to the earliest bid.
            Everyone else is a free agent: first come, first served, until his game kicks off.
          </p>
        </div>
      </div>
    </main>
  );
}
