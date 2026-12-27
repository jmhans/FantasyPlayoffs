import { NextResponse } from 'next/server';
import { runDueWork } from '@/app/lib/knockout/engine';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Called every ~10 minutes by the scheduler (.github/workflows/knockout-cron.yml), with
 * Authorization: Bearer $CRON_SECRET. Makes overdue autopicks (later: weekly cut, waivers).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const result = await runDueWork();
  return NextResponse.json({ ok: true, ...result });
}
