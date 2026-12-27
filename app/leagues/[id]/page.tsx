'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { lusitana } from '@/app/ui/fonts';
import UserDisplay from '@/app/ui/user-display';
import {
  getLeague,
  joinLeague,
  leaveLeague,
  removeLeagueMember,
  setLeagueOpen,
  updateLeagueSettings,
} from '@/app/lib/league-actions';
import { createNewDraft, deleteDraft } from '@/app/lib/draft-actions';
import { LeagueBadges, DAYS } from '@/app/leagues/league-badges';
import { SettingsFields, DEFAULT_SETTINGS_FORM, rosterSummary, type SettingsForm } from '@/app/leagues/settings-fields';
import { rosterSize, rosterSlots, sleepWindow } from '@/app/lib/knockout/rules';
import { AddTeam } from '@/app/leagues/[id]/add-team';
import { KnockoutActivity } from '@/app/leagues/[id]/activity';

type LeagueData = NonNullable<Awaited<ReturnType<typeof getLeague>>>;

const button = 'rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed';

function formFromSettings(s: LeagueData['league']['settings']): SettingsForm {
  return {
    totalRounds: s?.totalRounds ?? DEFAULT_SETTINGS_FORM.totalRounds,
    pickHours: s?.pickHours ?? DEFAULT_SETTINGS_FORM.pickHours,
    waiverBudget: s?.waiverBudget ?? DEFAULT_SETTINGS_FORM.waiverBudget,
    waiverDeadlineDow: s?.waiverDeadline?.dow ?? DEFAULT_SETTINGS_FORM.waiverDeadlineDow,
    waiverDeadlineTime: s?.waiverDeadline?.time ?? DEFAULT_SETTINGS_FORM.waiverDeadlineTime,
    sleepStart: s?.sleep?.start ?? DEFAULT_SETTINGS_FORM.sleepStart,
    sleepEnd: s?.sleep?.end ?? DEFAULT_SETTINGS_FORM.sleepEnd,
  };
}

function formatTime(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

export default function LeaguePage() {
  const params = useParams();
  const leagueId = parseInt(params.id as string);
  const [data, setData] = useState<LeagueData | null | undefined>(undefined);
  const [teamName, setTeamName] = useState('');
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editSettings, setEditSettings] = useState<SettingsForm>(DEFAULT_SETTINGS_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const d = await getLeague(leagueId);
    setData(d);
    if (d) {
      setEditName(d.league.name);
      setEditSettings(formFromSettings(d.league.settings));
    }
  }, [leagueId]);

  useEffect(() => {
    load();
  }, [load]);

  async function run(action: () => Promise<{ error: string } | { success: boolean }>, confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    const result = await action();
    if ('error' in result) setError(result.error);
    await load();
    setBusy(false);
    return !('error' in result);
  }

  if (data === undefined) return <main className="p-6 text-gray-500">Loading…</main>;
  if (data === null) {
    return (
      <main className="p-6">
        <p className="text-gray-700">League not found.</p>
        <Link href="/leagues" className="mt-4 inline-block text-blue-600">← Leagues</Link>
      </main>
    );
  }

  const { league, members, draft, viewer } = data;
  const s = league.settings ?? {};
  const preDraft = league.status === 'open' || league.status === 'locked';

  return (
    <main className="flex min-h-screen flex-col p-6 bg-white dark:bg-gray-900">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Link href="/leagues" className="text-sm text-blue-600">← Leagues</Link>
          <h1 className={`${lusitana.className} mt-1 text-3xl dark:text-white`}>{league.name}</h1>
          <div className="mt-2 flex items-center gap-3 text-sm text-gray-500">
            <span>{league.seasonYear} season</span>
            <LeagueBadges type={league.type} status={league.status} />
          </div>
        </div>
        <UserDisplay />
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 p-4 text-sm text-red-800">{error}</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        {/* Teams */}
        <section className="lg:col-span-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5">
          <h2 className="text-lg font-semibold dark:text-white">Teams ({members.length})</h2>

          {league.status === 'open' && viewer.loggedIn && !viewer.isMember && (
            <form
              className="mt-3 flex flex-wrap gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await run(() => joinLeague(leagueId, teamName))) setTeamName('');
              }}
            >
              <input required maxLength={40} value={teamName} onChange={(e) => setTeamName(e.target.value)}
                placeholder="Your team name" className="flex-1 min-w-48 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900" />
              <button disabled={busy} className={`${button} bg-green-600 hover:bg-green-500`}>Join league</button>
            </form>
          )}
          {league.status === 'open' && !viewer.loggedIn && (
            <p className="mt-3 text-sm text-gray-600 dark:text-gray-300">
              <a href="/auth/login" className="text-blue-600">Log in</a> to join this league.
            </p>
          )}

          <ul className="mt-4 divide-y divide-gray-100 dark:divide-gray-700">
            {members.length === 0 && <li className="py-3 text-sm text-gray-500">No teams yet.</li>}
            {members.map((m) => (
              <li key={m.memberId} className="flex items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-medium text-gray-900 dark:text-white">
                    {m.teamName || m.participantName}
                    {m.isMe && <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-800">You</span>}
                    {m.eliminatedWeek && (
                      <span className="ml-2 rounded-full bg-gray-200 px-2 py-0.5 text-xs text-gray-700">Out week {m.eliminatedWeek}</span>
                    )}
                  </p>
                  {m.teamName && <p className="text-xs text-gray-500">{m.participantName}</p>}
                </div>
                <div className="flex items-center gap-2">
                  {draft && league.type === 'knockout' && (
                    <Link href={`/leagues/${leagueId}/lineup?team=${m.participantId}`} className="text-sm text-blue-600">Lineup</Link>
                  )}
                  {draft && league.type !== 'knockout' && (
                    <Link href={`/roster/${m.participantId}?league=${leagueId}`} className="text-sm text-blue-600">Roster</Link>
                  )}
                  {m.isMe && league.status === 'open' && (
                    <button disabled={busy} className="text-sm text-red-600"
                      onClick={() => run(() => leaveLeague(leagueId), 'Leave this league?')}>Leave</button>
                  )}
                  {!m.isMe && viewer.canManage && preDraft && (
                    <button disabled={busy} className="text-sm text-red-600"
                      onClick={() => run(() => removeLeagueMember(leagueId, m.participantId), `Remove ${m.teamName || m.participantName}?`)}>
                      Remove
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>

        {/* Settings + commissioner */}
        <div className="space-y-6">
          <section className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold dark:text-white">Settings</h2>
              {viewer.canManage && preDraft && !editing && (
                <button className="text-sm text-blue-600" onClick={() => setEditing(true)}>Edit</button>
              )}
            </div>
            {!editing ? (
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between"><dt className="text-gray-500">Draft</dt><dd className="dark:text-white">Snake, {league.type === 'knockout' ? rosterSize(s) : (s.totalRounds ?? 7)} rounds, random order</dd></div>
                {league.type === 'knockout' && (
                  <>
                    <div className="flex justify-between gap-4"><dt className="text-gray-500">Roster</dt><dd className="text-right dark:text-white">{rosterSummary(rosterSlots(s))}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-gray-500">Pick clock</dt>
                      <dd className="text-right dark:text-white">{s.pickHours ?? 2} hours, paused {formatTime(sleepWindow(s).start)}–{formatTime(sleepWindow(s).end)} CT; autopick when it runs out</dd></div>
                    <div className="flex justify-between"><dt className="text-gray-500">Each week</dt><dd className="dark:text-white">Lowest score is cut</dd></div>
                    <div className="flex justify-between"><dt className="text-gray-500">Waiver budget</dt><dd className="dark:text-white">${s.waiverBudget ?? 100}</dd></div>
                    <div className="flex justify-between"><dt className="text-gray-500">Waivers process</dt>
                      <dd className="dark:text-white">{DAYS[s.waiverDeadline?.dow ?? 3]} {formatTime(s.waiverDeadline?.time ?? '19:00')} CT</dd></div>
                  </>
                )}
              </dl>
            ) : (
              <form className="mt-3 space-y-4" onSubmit={async (e) => {
                e.preventDefault();
                if (await run(() => updateLeagueSettings(leagueId, { name: editName, ...editSettings }))) setEditing(false);
              }}>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1" htmlFor="editName">League name</label>
                  <input id="editName" className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
                    value={editName} onChange={(e) => setEditName(e.target.value)} />
                </div>
                <SettingsFields type={league.type} value={editSettings} onChange={setEditSettings} />
                <div className="flex gap-2">
                  <button disabled={busy} className={`${button} bg-blue-600 hover:bg-blue-500`}>Save</button>
                  <button type="button" className="text-sm text-gray-600" onClick={() => {
                    setEditing(false);
                    setEditName(league.name);
                    setEditSettings(formFromSettings(league.settings));
                  }}>Cancel</button>
                </div>
              </form>
            )}
          </section>

          {(draft || viewer.canManage) && (
            <section className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 space-y-3">
              <h2 className="text-lg font-semibold dark:text-white">Draft</h2>
              {draft ? (
                <p className="text-sm text-gray-600 dark:text-gray-300">
                  {draft.isComplete ? 'Complete.' : `In progress: round ${draft.currentRound} of ${draft.totalRounds}.`}
                </p>
              ) : (
                <p className="text-sm text-gray-600 dark:text-gray-300">Not started.</p>
              )}
              <div className="flex flex-wrap gap-2">
                {draft && (
                  <Link href={`/draft?league=${leagueId}`} className={`${button} bg-green-600 hover:bg-green-500`}>Draft board</Link>
                )}
                {draft && (
                  <Link href={`/?league=${leagueId}`} className={`${button} bg-blue-600 hover:bg-blue-500`}>Standings</Link>
                )}
                {league.type === 'knockout' && viewer.isMember && (league.status === 'in_season' || league.status === 'complete') && (
                  <Link href={`/leagues/${leagueId}/lineup`} className={`${button} bg-purple-600 hover:bg-purple-500`}>My lineup</Link>
                )}
                {league.type === 'knockout' && (league.status === 'in_season' || league.status === 'complete') && (
                  <Link href={`/leagues/${leagueId}/players`} className={`${button} bg-amber-600 hover:bg-amber-500`}>Players</Link>
                )}
              </div>

              {viewer.canManage && (
                <div className="border-t border-gray-100 dark:border-gray-700 pt-3 space-y-2">
                  <p className="text-xs font-semibold uppercase text-gray-500">Commissioner</p>
                  <div className="flex flex-wrap gap-2">
                    {league.status === 'open' && (
                      <button disabled={busy} className={`${button} bg-orange-600 hover:bg-orange-500`}
                        onClick={() => run(() => setLeagueOpen(leagueId, false), 'Close signups? Nobody else can join unless you reopen.')}>
                        Close signups
                      </button>
                    )}
                    {league.status === 'locked' && (
                      <>
                        <button disabled={busy} className={`${button} bg-gray-500 hover:bg-gray-400`}
                          onClick={() => run(() => setLeagueOpen(leagueId, true))}>Reopen signups</button>
                        <button disabled={busy || members.length < 2} className={`${button} bg-green-600 hover:bg-green-500`}
                          onClick={() => run(() => createNewDraft(leagueId),
                            `Start the draft with these ${members.length} teams in a random order?`)}>
                          Start draft
                        </button>
                      </>
                    )}
                    {league.status === 'drafting' && (
                      <>
                        <button disabled={busy} className={`${button} bg-orange-600 hover:bg-orange-500`}
                          onClick={() => run(() => createNewDraft(leagueId), 'Restart the draft? Every pick is cleared and the order is re-randomized.')}>
                          Restart draft
                        </button>
                        <button disabled={busy} className={`${button} bg-red-600 hover:bg-red-500`}
                          onClick={() => run(() => deleteDraft(leagueId), 'Delete the draft and every pick? Signups stay closed.')}>
                          Delete draft
                        </button>
                      </>
                    )}
                  </div>
                  {league.status === 'open' && (
                    <p className="text-xs text-gray-500">Close signups when everyone has joined; then you can start the draft.</p>
                  )}
                  {preDraft && (
                    <div className="border-t border-gray-100 dark:border-gray-700 pt-3">
                      <AddTeam leagueId={leagueId} memberCount={members.length} onAdded={load} />
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {league.type === 'knockout' && draft && <KnockoutActivity leagueId={leagueId} />}
    </main>
  );
}
