'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useUser } from '@auth0/nextjs-auth0/client';
import { lusitana } from '@/app/ui/fonts';
import { isAdmin } from '@/app/lib/auth-utils';
import { createLeague } from '@/app/lib/league-actions';
import type { LeagueType } from '@/app/lib/db/schema';
import { SettingsFields, DEFAULT_SETTINGS_FORM, type SettingsForm } from '@/app/leagues/settings-fields';

// The NFL season a playoff belongs to: Jan–Aug still belongs to the previous fall's season
function currentSeasonYear() {
  const now = new Date();
  return now.getMonth() < 8 ? now.getFullYear() - 1 : now.getFullYear();
}

const TYPES: { value: LeagueType; title: string; blurb: string }[] = [
  { value: 'classic', title: 'Classic', blurb: 'Draft a roster once; most total playoff points wins.' },
  {
    value: 'knockout',
    title: 'Knockout',
    blurb: 'Slow snake draft. Each playoff week the lowest-scoring team is cut; its players go to waivers (FAAB bids).',
  },
];

export default function NewLeaguePage() {
  const router = useRouter();
  const { user, isLoading } = useUser();
  const [name, setName] = useState('');
  const [seasonYear, setSeasonYear] = useState(currentSeasonYear());
  const [type, setType] = useState<LeagueType>('knockout');
  const [settings, setSettings] = useState<SettingsForm>(DEFAULT_SETTINGS_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (isLoading) return <main className="p-6 text-gray-500">Loading…</main>;
  if (!user || !isAdmin(user)) {
    return (
      <main className="p-6">
        <p className="rounded-md bg-red-50 p-4 text-red-800">Only site admins can create leagues.</p>
        <Link href="/leagues" className="mt-4 inline-block text-blue-600">← Leagues</Link>
      </main>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const result = await createLeague({ name, seasonYear, type, settings });
    if ('error' in result) {
      setError(result.error);
      setSaving(false);
    } else {
      router.push(`/leagues/${result.leagueId}`);
    }
  }

  return (
    <main className="flex min-h-screen flex-col p-6 bg-white dark:bg-gray-900">
      <Link href="/leagues" className="text-sm text-blue-600">← Leagues</Link>
      <h1 className={`${lusitana.className} mt-2 text-3xl dark:text-white`}>New league</h1>

      <form onSubmit={submit} className="mt-6 max-w-2xl space-y-6">
        {error && <p className="rounded-md bg-red-50 p-4 text-sm text-red-800">{error}</p>}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="name" className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1">League name</label>
            <input id="name" required className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
              value={name} onChange={(e) => setName(e.target.value)} placeholder={`${seasonYear} Knockout`} />
          </div>
          <div>
            <label htmlFor="year" className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1">Season</label>
            <input id="year" type="number" className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
              value={seasonYear} onChange={(e) => setSeasonYear(parseInt(e.target.value) || 0)} />
            <p className="mt-1 text-xs text-gray-500">The NFL season: {seasonYear}–{String(seasonYear + 1).slice(2)} playoffs.</p>
          </div>
        </div>

        <fieldset>
          <legend className="text-sm font-medium text-gray-700 dark:text-gray-200 mb-2">League type</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {TYPES.map((t) => (
              <label key={t.value}
                className={`cursor-pointer rounded-lg border p-4 ${type === t.value ? 'border-blue-500 ring-2 ring-blue-200' : 'border-gray-200'} bg-white dark:bg-gray-800`}>
                <input type="radio" name="type" value={t.value} checked={type === t.value}
                  onChange={() => setType(t.value)} className="sr-only" />
                <p className="font-semibold text-gray-900 dark:text-white">{t.title}</p>
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">{t.blurb}</p>
              </label>
            ))}
          </div>
        </fieldset>

        <SettingsFields type={type} value={settings} onChange={setSettings} />

        <p className="text-sm text-gray-500">
          The league opens for signups right away. You&apos;ll be its commissioner; you can change these settings until the draft starts.
        </p>
        <button type="submit" disabled={saving}
          className="rounded-lg bg-blue-600 px-6 py-3 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">
          {saving ? 'Creating…' : 'Create league'}
        </button>
      </form>
    </main>
  );
}
