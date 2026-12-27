import { NextResponse } from 'next/server';
import { runDueWork } from '@/app/lib/knockout/engine';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Called every 5 minutes by the Vercel cron in vercel.json, with Authorization: Bearer $CRON_SECRET.
 * Runs whatever Knockout work is due: autopicks, the weekly cut, waivers, default lineups.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const result = await runDueWork();
  return NextResponse.json({ ok: true, ...result });
}
