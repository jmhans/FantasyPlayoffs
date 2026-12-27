'use client';

/**
 * The league the visitor is looking at, remembered across pages (localStorage) so the menu's
 * Standings and Draft links open that league. Any page showing a league calls rememberLeague.
 */
const KEY = 'fp.selectedLeague';
export const LEAGUE_EVENT = 'fp:selected-league';

export function rememberedLeague(): number | null {
  if (typeof window === 'undefined') return null;
  const id = parseInt(window.localStorage.getItem(KEY) ?? '');
  return Number.isNaN(id) ? null : id;
}

export function rememberLeague(id: number | null | undefined) {
  if (typeof window === 'undefined' || !id || rememberedLeague() === id) return;
  window.localStorage.setItem(KEY, String(id));
  window.dispatchEvent(new CustomEvent(LEAGUE_EVENT, { detail: id }));
}

/** Something about the selected league changed (e.g. a team was renamed): the menu reloads it. */
export const LEAGUE_UPDATED_EVENT = 'fp:league-updated';
export function notifyLeagueUpdated() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(LEAGUE_UPDATED_EVENT));
}
