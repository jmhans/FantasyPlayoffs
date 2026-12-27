/**
 * Everything in a Knockout league that happens on a schedule rather than on a click.
 * Every step is safe to run repeatedly: it only acts on work that is due and not yet done.
 */
import { runDueAutopicks } from '@/app/lib/draft-core';

export async function runDueWork() {
  const autopicks = await runDueAutopicks();
  return { autopicks: autopicks.length };
}
