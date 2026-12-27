'use client';

import { useEffect, useMemo, useState } from 'react';
import { addLeagueMember, getAddableUsers } from '@/app/lib/league-actions';

type Addable = Extract<Awaited<ReturnType<typeof getAddableUsers>>, { success: true }>;
type Candidate = Addable['users'][number];

const input = 'w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900';

/** Commissioner: add any site user (or a name only) as a team, before the draft. */
export function AddTeam({ leagueId, memberCount, onAdded }: { leagueId: number; memberCount: number; onAdded: () => void }) {
  const [data, setData] = useState<Addable | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Candidate | null>(null);
  const [byName, setByName] = useState(false);
  const [personName, setPersonName] = useState('');
  const [teamName, setTeamName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reload the candidate list whenever the member list changes
  useEffect(() => {
    getAddableUsers(leagueId).then((r) => ('error' in r ? setLoadError(r.error) : setData(r)));
  }, [leagueId, memberCount]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const users = data?.users ?? [];
    return (q ? users.filter((u) => u.name.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q)) : users).slice(0, 8);
  }, [data, query]);

  function reset() {
    setChosen(null);
    setByName(false);
    setPersonName('');
    setTeamName('');
    setQuery('');
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const who = byName
      ? { name: personName }
      : chosen?.auth0Id && data?.source === 'auth0'
        ? { auth0Id: chosen.auth0Id }
        : { participantId: chosen!.participantId! };
    const result = await addLeagueMember(leagueId, who, teamName);
    setBusy(false);
    if ('error' in result) {
      setError(result.error);
    } else {
      reset();
      onAdded();
    }
  }

  if (loadError) return <p className="text-sm text-red-700">{loadError}</p>;
  if (!data) return <p className="text-sm text-gray-500">Loading people…</p>;

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-gray-700 dark:text-gray-200">Add a team</p>
      {data.source === 'participants' && (
        <p className="text-xs text-gray-500">
          Showing people already in this app. To pick from every site login, set up Auth0 user lookup (see README).
        </p>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}

      {!chosen && !byName ? (
        <>
          <input className={input} placeholder="Search by name or email" value={query} onChange={(e) => setQuery(e.target.value)} />
          <ul className="max-h-56 overflow-y-auto divide-y divide-gray-100 rounded-md border border-gray-200 dark:border-gray-700">
            {matches.length === 0 && <li className="p-2 text-sm text-gray-500">No matches.</li>}
            {matches.map((u) => (
              <li key={u.auth0Id ?? `p${u.participantId}`}>
                <button
                  type="button"
                  className="w-full p-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-700"
                  onClick={() => {
                    setChosen(u);
                    setTeamName(u.name);
                  }}
                >
                  <span className="font-medium text-gray-900 dark:text-white">{u.name}</span>
                  {u.email && <span className="ml-2 text-xs text-gray-500">{u.email}</span>}
                  {!u.auth0Id && <span className="ml-2 text-xs text-gray-400">(no login yet)</span>}
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="text-sm text-blue-600" onClick={() => setByName(true)}>
            Not on the site yet? Add by name
          </button>
        </>
      ) : (
        <form onSubmit={add} className="space-y-2">
          {byName ? (
            <>
              <input className={input} required placeholder="Person's name" value={personName}
                onChange={(e) => { setPersonName(e.target.value); if (!teamName || teamName === personName) setTeamName(e.target.value); }} />
              <p className="text-xs text-gray-500">They can claim this team from the standings page after they log in.</p>
            </>
          ) : (
            <p className="text-sm text-gray-700 dark:text-gray-200">
              Adding <span className="font-medium">{chosen!.name}</span>{chosen!.email ? ` (${chosen!.email})` : ''}
            </p>
          )}
          <input className={input} required maxLength={40} placeholder="Team name" value={teamName} onChange={(e) => setTeamName(e.target.value)} />
          <div className="flex gap-2">
            <button disabled={busy} className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-500 disabled:opacity-50">
              {busy ? 'Adding…' : 'Add team'}
            </button>
            <button type="button" className="text-sm text-gray-600 dark:text-gray-300" onClick={reset}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
