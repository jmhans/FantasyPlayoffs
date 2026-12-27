/**
 * Knockout rules shared by server and client code (no database access here).
 */
import type { League, LeagueSettings } from '@/app/lib/db/schema';

/** Starting slots plus bench. FLEX takes RB, WR or TE. No position maximums. */
export const DEFAULT_KNOCKOUT_SLOTS: Record<string, number> = { QB: 1, RB: 1, WR: 1, TE: 1, FLEX: 2, BN: 4 };
export const FLEX_POSITIONS = ['RB', 'WR', 'TE'];
export const STARTING_SLOT_ORDER = ['QB', 'RB', 'WR', 'TE', 'FLEX'];

/** Playoff weeks as stored (NFL weeks): Wild Card, Divisional, Conference, Super Bowl. 22 is the Pro Bowl. */
export const PLAYOFF_WEEKS = [19, 20, 21, 23];
export const WEEK_LABEL: Record<number, string> = { 19: 'Wild Card', 20: 'Divisional', 21: 'Conference', 23: 'Super Bowl' };
/** ESPN numbers postseason weeks 1–5 (seasontype=3). */
export const espnPlayoffWeek = (nflWeek: number) => nflWeek - 18;

export const DEFAULT_SLEEP = { start: '22:00', end: '07:00' };
export const LEAGUE_TZ = 'America/Chicago';

export function rosterSlots(settings: LeagueSettings | null | undefined): Record<string, number> {
  return settings?.rosterSlots ?? DEFAULT_KNOCKOUT_SLOTS;
}

export function rosterSize(settings: LeagueSettings | null | undefined): number {
  return Object.values(rosterSlots(settings)).reduce((a, b) => a + b, 0);
}

/** Positions a knockout team may roster: anything that can fill a starting slot. */
export function eligiblePositions(settings: LeagueSettings | null | undefined): string[] {
  const slots = Object.keys(rosterSlots(settings)).filter((s) => s !== 'BN');
  const set = new Set<string>();
  for (const s of slots) (s === 'FLEX' ? FLEX_POSITIONS : [s]).forEach((p) => set.add(p));
  return [...set];
}

/** Starting slot names expanded, e.g. ['QB','RB','WR','TE','FLEX1','FLEX2']. */
export function startingSlots(settings: LeagueSettings | null | undefined): string[] {
  const slots = rosterSlots(settings);
  const out: string[] = [];
  for (const s of STARTING_SLOT_ORDER) {
    const n = slots[s] ?? 0;
    for (let i = 1; i <= n; i++) out.push(n > 1 ? `${s}${i}` : s);
  }
  return out;
}

export function slotAccepts(slot: string, position: string): boolean {
  const base = slot.replace(/\d+$/, '');
  return base === 'FLEX' ? FLEX_POSITIONS.includes(position) : base === position;
}

export function isKnockout(league: Pick<League, 'type'>) {
  return league.type === 'knockout';
}

// ---- Time in the league's zone (US Central) ----

function tzOffsetMs(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Wall-clock parts of `date` in the league zone. */
export function zonedParts(date: Date, tz = LEAGUE_TZ) {
  const local = new Date(date.getTime() + tzOffsetMs(date, tz));
  return {
    year: local.getUTCFullYear(), month: local.getUTCMonth(), day: local.getUTCDate(),
    hour: local.getUTCHours(), minute: local.getUTCMinutes(), dow: local.getUTCDay(),
  };
}

/** The instant when the league zone reads year-month-day hh:mm. */
export function zonedTime(year: number, month: number, day: number, hhmm: string, tz = LEAGUE_TZ): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const guess = Date.UTC(year, month, day, h, m);
  let t = guess - tzOffsetMs(new Date(guess), tz);
  t = guess - tzOffsetMs(new Date(t), tz); // second pass settles DST edges
  return new Date(t);
}

/** The first moment strictly after `after` when the league zone reads hh:mm. */
export function nextZoned(after: Date, hhmm: string, tz = LEAGUE_TZ): Date {
  const p = zonedParts(after, tz);
  let candidate = zonedTime(p.year, p.month, p.day, hhmm, tz);
  if (candidate.getTime() <= after.getTime()) candidate = zonedTime(p.year, p.month, p.day + 1, hhmm, tz);
  return candidate;
}

function minutesOfDay(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function sleepWindow(settings: LeagueSettings | null | undefined) {
  return settings?.sleep ?? DEFAULT_SLEEP;
}

/** Is the draft clock paused at this moment (overnight window, which may wrap midnight)? */
export function isAsleep(at: Date, sleep = DEFAULT_SLEEP, tz = LEAGUE_TZ): boolean {
  const p = zonedParts(at, tz);
  const now = p.hour * 60 + p.minute;
  const start = minutesOfDay(sleep.start);
  const end = minutesOfDay(sleep.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** `start` plus `hours` of awake time: the clock doesn't run during the sleep window. */
export function addAwakeTime(start: Date, hours: number, sleep = DEFAULT_SLEEP, tz = LEAGUE_TZ): Date {
  let cursor = new Date(start);
  let remaining = hours * 3600_000;
  for (let guard = 0; remaining > 0 && guard < 1000; guard++) {
    if (isAsleep(cursor, sleep, tz)) {
      cursor = nextZoned(cursor, sleep.end, tz);
      continue;
    }
    const nextSleep = nextZoned(cursor, sleep.start, tz);
    const chunk = Math.min(remaining, nextSleep.getTime() - cursor.getTime());
    cursor = new Date(cursor.getTime() + chunk);
    remaining -= chunk;
  }
  return cursor;
}
