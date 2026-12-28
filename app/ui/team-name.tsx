'use client';

import { useState } from 'react';
import { lusitana } from '@/app/ui/fonts';
import { renameTeam } from '@/app/lib/league-actions';
import { notifyLeagueUpdated } from '@/app/ui/selected-league';

/** A team page's title; its owner (or the commissioner) can rename the team in place. */
export default function TeamName({
  leagueId,
  participantId,
  name,
  canRename,
  onRenamed,
}: {
  leagueId: number;
  participantId: number;
  name: string;
  canRename: boolean;
  onRenamed?: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await renameTeam(leagueId, participantId, value);
    setBusy(false);
    if ('error' in r) return setError(r.error);
    setEditing(false);
    onRenamed?.(r.name);
    notifyLeagueUpdated();
  }

  if (editing) {
    return (
      <form onSubmit={save} className="mt-1 flex flex-wrap items-center gap-2">
        <input
          autoFocus
          aria-label="Team name"
          value={value}
          maxLength={40}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
          className="rounded-md border border-gray-300 bg-white px-2 py-1 text-lg text-gray-900"
        />
        <button type="submit" disabled={busy} className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={() => { setEditing(false); setValue(name); setError(null); }} className="rounded-md px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800">
          Cancel
        </button>
        {error && <span className="w-full text-sm text-red-600">{error}</span>}
      </form>
    );
  }

  return (
    <div className="mt-1 flex items-center gap-2">
      <h1 className={`${lusitana.className} text-2xl text-gray-900 dark:text-white md:text-3xl`}>{name}</h1>
      {canRename && (
        <button
          type="button"
          onClick={() => { setValue(name); setEditing(true); }}
          className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
          aria-label="Rename team"
          title="Rename team"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z" />
          </svg>
        </button>
      )}
    </div>
  );
}
