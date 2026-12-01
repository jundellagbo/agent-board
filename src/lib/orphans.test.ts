import assert from "node:assert/strict";
import { test } from "node:test";

import { stateAfterWaiting, sweepOrphans } from "./orphans.ts";
import type { RunState, Task } from "./types";

const card = (id: string, runState: RunState) => ({ id, runState }) as Task;
const GRACE = 10_000;

test("a running card with no agent is released after the grace period", () => {
  const since = new Map<string, number>();
  const tasks = [card("a", "running")];
  const none = () => false;
  assert.deepEqual(sweepOrphans(tasks, none, none, since, 0, GRACE), []);
  assert.deepEqual(sweepOrphans(tasks, none, none, since, 9_999, GRACE), []);
  assert.deepEqual(sweepOrphans(tasks, none, none, since, 10_000, GRACE), ["a"]);
});

test("every active state counts, and settled states never do", () => {
  const since = new Map<string, number>();
  const tasks = (["queued", "planning", "running", "needs_approval", "idle", "done", "failed", "blocked"] as RunState[])
    .map((state) => card(state, state));
  const none = () => false;
  sweepOrphans(tasks, none, none, since, 0, GRACE);
  assert.deepEqual(
    sweepOrphans(tasks, none, none, since, GRACE, GRACE).sort(),
    ["needs_approval", "planning", "queued", "running"],
  );
});

test("a card with a live terminal or still starting is never released", () => {
  const since = new Map<string, number>();
  const tasks = [card("live", "running"), card("starting", "queued")];
  const live = (id: string) => id === "live";
  const starting = (id: string) => id === "starting";
  for (const now of [0, GRACE, GRACE * 5]) {
    assert.deepEqual(sweepOrphans(tasks, live, starting, since, now, GRACE), []);
  }
});

test("an agent that reappears resets the clock", () => {
  const since = new Map<string, number>();
  const tasks = [card("a", "running")];
  const none = () => false;
  const all = () => true;
  sweepOrphans(tasks, none, none, since, 0, GRACE);
  sweepOrphans(tasks, all, none, since, 5_000, GRACE);
  assert.deepEqual(sweepOrphans(tasks, none, none, since, 12_000, GRACE), [], "clock restarted at 12s");
  assert.deepEqual(sweepOrphans(tasks, none, none, since, 22_000, GRACE), ["a"]);
});

test("the clock survives the board reloading between sweeps", () => {
  // The board reloads on every change; a clock reset per reload never fired.
  const since = new Map<string, number>();
  const none = () => false;
  for (let now = 0; now < GRACE; now += 1_000) {
    assert.deepEqual(sweepOrphans([card("a", "running")], none, none, since, now, GRACE), []);
  }
  assert.deepEqual(sweepOrphans([card("a", "running")], none, none, since, GRACE, GRACE), ["a"]);
});

test("after a run closes, leaving the approval prompt settles the card", () => {
  assert.equal(stateAfterWaiting(true, false, false), "needs_approval");
  assert.equal(stateAfterWaiting(false, false, false), "running", "live run resumes");
  assert.equal(stateAfterWaiting(false, true, true), "done", "closed and quiet: not Working");
  assert.equal(stateAfterWaiting(false, true, false), "running", "put back to work: idle sweep settles it");
});
