'use client';

import type { LeagueType } from '@/app/lib/db/schema';
import { DAYS } from '@/app/leagues/league-badges';

export type SettingsForm = {
  totalRounds: number;
  pickHours: number;
  waiverBudget: number;
  waiverDeadlineDow: number;
  waiverDeadlineTime: string;
};

export const DEFAULT_SETTINGS_FORM: SettingsForm = {
  totalRounds: 7,
  pickHours: 2,
  waiverBudget: 100,
  waiverDeadlineDow: 3,
  waiverDeadlineTime: '19:00',
};

const input = 'w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900';
const label = 'block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1';

/** Draft rounds for every league; pick clock and waiver settings for knockout leagues. */
export function SettingsFields({
  type,
  value,
  onChange,
}: {
  type: LeagueType;
  value: SettingsForm;
  onChange: (next: SettingsForm) => void;
}) {
  const set = <K extends keyof SettingsForm>(key: K, v: SettingsForm[K]) => onChange({ ...value, [key]: v });

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div>
        <label className={label} htmlFor="totalRounds">Draft rounds</label>
        <input id="totalRounds" type="number" min={1} max={30} className={input}
          value={value.totalRounds} onChange={(e) => set('totalRounds', parseInt(e.target.value) || 0)} />
        <p className="mt-1 text-xs text-gray-500">Roster positions come later; for now, one round per roster spot.</p>
      </div>
      {type === 'knockout' && (
        <>
          <div>
            <label className={label} htmlFor="pickHours">Pick clock (hours per pick)</label>
            <input id="pickHours" type="number" min={0.25} max={72} step={0.25} className={input}
              value={value.pickHours} onChange={(e) => set('pickHours', parseFloat(e.target.value) || 0)} />
          </div>
          <div>
            <label className={label} htmlFor="waiverBudget">Waiver budget ($ per team)</label>
            <input id="waiverBudget" type="number" min={0} className={input}
              value={value.waiverBudget} onChange={(e) => set('waiverBudget', parseInt(e.target.value) || 0)} />
          </div>
          <div>
            <label className={label} htmlFor="waiverDow">Waivers process (US Central)</label>
            <div className="flex gap-2">
              <select id="waiverDow" className={input} value={value.waiverDeadlineDow}
                onChange={(e) => set('waiverDeadlineDow', parseInt(e.target.value))}>
                {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
              <input type="time" className={input} value={value.waiverDeadlineTime}
                onChange={(e) => set('waiverDeadlineTime', e.target.value)} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
