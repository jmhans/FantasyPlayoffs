'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useUser } from '@auth0/nextjs-auth0/client';
import { lusitana } from '@/app/ui/fonts';
import { isAdmin } from '@/app/lib/auth-utils';
import { getLeague } from '@/app/lib/league-actions';
import { LEAGUE_EVENT, LEAGUE_UPDATED_EVENT, rememberedLeague, rememberLeague } from '@/app/ui/selected-league';

type NavItem = { href: string; label: string };

/**
 * Site frame: a slim top bar (menu button, title, signed-in user, login/logout) and the
 * navigation menu — a slide-in drawer on small screens, a fixed left column from md up.
 */
export default function AppShell({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useUser();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [leagueId, setLeagueId] = useState<number | null>(null);
  const [league, setLeague] = useState<{ id: number; name: string; teams: NavItem[] } | null>(null);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    const bump = () => setReloads((n) => n + 1);
    window.addEventListener(LEAGUE_UPDATED_EVENT, bump);
    return () => window.removeEventListener(LEAGUE_UPDATED_EVENT, bump);
  }, []);

  // The selected league: whichever league page or ?league= the visitor is on, else the last one seen
  useEffect(() => {
    const fromPath = pathname.match(/^\/leagues\/(\d+)/)?.[1];
    const fromQuery = new URLSearchParams(window.location.search).get('league');
    const id = parseInt(fromPath ?? fromQuery ?? '');
    if (!Number.isNaN(id)) rememberLeague(id);
    setLeagueId(rememberedLeague());
  }, [pathname]);
  useEffect(() => {
    const onChange = (e: Event) => setLeagueId((e as CustomEvent<number>).detail);
    window.addEventListener(LEAGUE_EVENT, onChange);
    return () => window.removeEventListener(LEAGUE_EVENT, onChange);
  }, []);

  // The selected league's name and the viewer's teams in it
  useEffect(() => {
    if (!leagueId) return setLeague(null);
    let live = true;
    getLeague(leagueId)
      .then((d) => {
        if (!live || !d) return;
        const knockout = d.league.type === 'knockout';
        const teams = d.members
          .filter((m) => m.isMe)
          .map((m) => ({
            href: knockout ? `/leagues/${d.league.id}/lineup?team=${m.participantId}` : `/roster/${m.participantId}?league=${d.league.id}`,
            label: m.teamName || m.participantName,
          }));
        setLeague({ id: d.league.id, name: d.league.name, teams });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [leagueId, user?.sub, reloads]);

  // Close the drawer on navigation and with Escape
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const withLeague = (path: string) => (leagueId ? `${path}?league=${leagueId}` : path);
  const main: NavItem[] = [{ href: '/', label: 'Leagues' }];
  const leagueLinks: NavItem[] = [
    ...(leagueId ? [{ href: `/leagues/${leagueId}`, label: 'League home' }] : []),
    { href: withLeague('/standings'), label: 'Standings' },
    { href: withLeague('/draft'), label: 'Draft' },
  ];
  const general: NavItem[] = [{ href: '/scores', label: 'Live Scores' }];
  const leagueName = league?.id === leagueId ? league.name : undefined;
  const myTeams = league?.id === leagueId ? league.teams : [];
  const more: NavItem[] = [];
  if (user) more.push({ href: '/participants/create', label: 'Add Participant' });
  if (user && isAdmin(user)) more.push({ href: '/admin', label: 'Admin' });

  const isActive = (href: string) => {
    const path = href.split('?')[0];
    if (path === '/') return pathname === '/' || pathname === '/leagues/new';
    if (/^\/leagues\/\d+$/.test(path)) return pathname === path;
    return pathname === path || pathname.startsWith(`${path}/`);
  };
  const link = (item: NavItem) => (
    <Link
      key={item.href}
      href={item.href}
      aria-current={isActive(item.href) ? 'page' : undefined}
      className={`block rounded-md px-3 py-2 text-sm font-medium transition-colors ${
        isActive(item.href)
          ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-200'
          : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'
      }`}
    >
      {item.label}
    </Link>
  );
  const section = (title: string) => (
    <div className="px-3 pb-1 pt-4 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">{title}</div>
  );
  const userName = user ? user.name || user.email || user.nickname || 'Signed in' : '';

  return (
    <>
      <header className="sticky top-0 z-40 flex h-12 items-center gap-2 bg-blue-600 px-3 text-white shadow-sm dark:bg-blue-700">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="-ml-1 flex h-9 w-9 items-center justify-center rounded-md hover:bg-blue-500 md:hidden"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          aria-controls="site-nav"
        >
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" viewBox="0 0 24 24" aria-hidden="true">
            {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 6h16M4 12h16M4 18h16" />}
          </svg>
        </button>
        <Link href="/" className={`${lusitana.className} truncate text-lg font-bold md:text-xl`}>
          Fantasy Playoffs
        </Link>
        <div className="ml-auto flex min-w-0 items-center gap-3 text-sm">
          {isLoading ? null : user ? (
            <>
              <span className="hidden max-w-[16rem] truncate sm:inline" title={userName}>{userName}</span>
              <a href="/auth/logout" className="shrink-0 rounded-md bg-blue-700 px-3 py-1 font-medium hover:bg-blue-800 dark:bg-blue-800 dark:hover:bg-blue-900">
                Logout
              </a>
            </>
          ) : (
            <a href="/auth/login" className="shrink-0 rounded-md bg-white px-3 py-1 font-medium text-blue-700 hover:bg-blue-50">
              Login
            </a>
          )}
        </div>
      </header>

      {/* Backdrop for the mobile drawer */}
      <div
        className={`fixed inset-0 top-12 z-30 bg-black/40 transition-opacity md:hidden ${open ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />

      <nav
        id="site-nav"
        aria-label="Site"
        className={`fixed bottom-0 left-0 top-12 z-30 w-60 overflow-y-auto border-r border-gray-200 bg-white p-3 transition-transform duration-200 dark:border-gray-800 dark:bg-gray-900 md:w-52 md:translate-x-0 ${
          open ? 'translate-x-0 shadow-xl' : '-translate-x-full'
        }`}
      >
        {user && <div className="truncate px-3 pb-2 text-sm text-gray-500 dark:text-gray-400 sm:hidden">{userName}</div>}
        <div className="space-y-1">{main.map(link)}</div>
        <div className="mt-4 truncate px-3 pb-1 text-sm font-semibold text-blue-700 dark:text-blue-300" title={leagueName}>
          {leagueName ?? 'League'}
        </div>
        <div className="ml-3 space-y-1 border-l-2 border-blue-200 pl-2 dark:border-blue-900">
          {leagueLinks.map(link)}
          {myTeams.length > 0 && (
            <>
              <div className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">My team{myTeams.length > 1 ? 's' : ''}</div>
              {myTeams.map(link)}
            </>
          )}
        </div>
        <div className="mt-3 space-y-1 border-t border-gray-200 pt-3 dark:border-gray-800">{general.map(link)}</div>
        {more.length > 0 && (
          <>
            {section('More')}
            <div className="space-y-1">{more.map(link)}</div>
          </>
        )}
      </nav>

      <div className="md:pl-52">{children}</div>
    </>
  );
}
