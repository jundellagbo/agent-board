import type { RunState, Task } from "./types";

export const ACTIVE_STATES: RunState[] = ["queued", "planning", "running", "needs_approval"];

/**
 * Cards marked active with no agent behind them in this window — a closed
 * terminal, a spawn that died, a start that failed half way. Left alone they
 * hold their lane on Working forever and stall auto-run behind them, so once a
 * card has looked orphaned for the whole grace period it is returned here to be
 * dropped back to idle. `since` carries first sightings between sweeps.
 */
export function sweepOrphans(
  tasks: Task[],
  hasLiveSession: (taskId: string) => boolean,
  isStarting: (taskId: string) => boolean,
  since: Map<string, number>,
  now: number,
  grace: number,
): string[] {
  const expired: string[] = [];
  const seen = new Set<string>();
  for (const task of tasks) {
    const orphan =
      ACTIVE_STATES.includes(task.runState) && !hasLiveSession(task.id) && !isStarting(task.id);
    if (!orphan) continue;
    seen.add(task.id);
    const first = since.get(task.id) ?? now;
    since.set(task.id, first);
    if (now - first >= grace) {
      since.delete(task.id);
      expired.push(task.id);
    }
  }
  for (const id of since.keys()) if (!seen.has(id)) since.delete(id);
  return expired;
}

/**
 * Where a card goes when its agent stops or starts waiting on a person.
 *
 * After the run has closed, "no longer waiting" only means running again if the
 * idle sweep is still watching the session; otherwise nothing would ever settle
 * the card and it would sit on Working for good.
 */
export function stateAfterWaiting(
  waiting: boolean,
  runClosed: boolean,
  sessionSettled: boolean,
): RunState {
  if (waiting) return "needs_approval";
  return runClosed && sessionSettled ? "done" : "running";
}
