import type { LeagueStatus, LeagueType } from '@/app/lib/db/schema';

const TYPE_LABEL: Record<LeagueType, string> = { classic: 'Classic', knockout: 'Knockout' };
const STATUS_LABEL: Record<LeagueStatus, string> = {
  open: 'Open for signups',
  locked: 'Signups closed',
  drafting: 'Drafting',
  in_season: 'In season',
  complete: 'Complete',
};

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function LeagueBadges({ type, status }: { type: LeagueType; status: LeagueStatus }) {
  return (
    <span className="flex flex-wrap gap-2 text-xs font-medium">
      <span className={`rounded-full px-2 py-0.5 ${type === 'knockout' ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'}`}>
        {TYPE_LABEL[type]}
      </span>
      <span className="rounded-full bg-gray-100 px-2 py-0.5 text-gray-700">{STATUS_LABEL[status]}</span>
    </span>
  );
}
