import assert from "node:assert/strict";
import { test } from "node:test";

import { Reloader, type Loaded } from "./reloader.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function harness(latency: (key: string, call: number) => number) {
  const applied: { key: string; value: string }[] = [];
  let calls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const reloader = new Reloader<string, string>(
    "",
    async (key) => {
      const call = ++calls;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(latency(key, call));
      inFlight -= 1;
      return `${key}#${call}`;
    },
    (key, result: Loaded<string>) => {
      if (result.ok) applied.push({ key, value: result.value });
    },
  );
  return { reloader, applied, calls: () => calls, maxInFlight: () => maxInFlight };
}

test("switching projects fast only ever shows the last one selected", async () => {
  // Earlier projects answer slowest, the worst case for a last-to-land race.
  const { reloader, applied } = harness((key) => (key === "p9" ? 1 : 40 - Number(key.slice(1)) * 4));
  for (let index = 0; index < 10; index += 1) void reloader.select(`p${index}`);
  await sleep(80);
  assert.deepEqual(
    applied.map((entry) => entry.key),
    ["p9"],
    "a stale project's board reached the screen",
  );
});

test("random latency across 200 rapid switches never shows a stale board", async () => {
  for (let round = 0; round < 20; round += 1) {
    const { reloader, applied } = harness(() => Math.random() * 15);
    let last = "";
    for (let index = 0; index < 10; index += 1) {
      last = `p${Math.floor(Math.random() * 4)}`;
      void reloader.select(last);
      if (Math.random() < 0.5) await sleep(Math.random() * 5);
    }
    await sleep(40);
    assert.ok(applied.length > 0, "the selected project never loaded");
    assert.equal(applied.at(-1)!.key, last, `round ${round} ended on a stale board`);
  }
});

test("reselecting the same project discards the older load", async () => {
  const { reloader, applied } = harness((_, call) => (call === 1 ? 30 : 1));
  void reloader.select("p1");
  await sleep(2);
  void reloader.select("p1");
  await sleep(50);
  assert.deepEqual(applied.map((entry) => entry.value), ["p1#2"], "old data overwrote newer data");
});

test("a burst of change events collapses into at most one follow-up load", async () => {
  const { reloader, applied, calls, maxInFlight } = harness(() => 10);
  await reloader.select("p1");
  const burst = Array.from({ length: 50 }, () => reloader.refresh());
  await Promise.all(burst);
  await sleep(30);
  assert.equal(calls(), 3, "initial load, the burst's load, one follow-up");
  assert.equal(maxInFlight(), 1, "loads never overlap");
  assert.equal(applied.at(-1)!.key, "p1");
});

test("a failed load is reported and the next refresh recovers", async () => {
  let fail = true;
  const results: Loaded<string>[] = [];
  const reloader = new Reloader<string, string>(
    "p1",
    async (key) => {
      if (fail) throw new Error("db locked");
      return key;
    },
    (_, result) => results.push(result),
  );
  await reloader.refresh();
  fail = false;
  await reloader.refresh();
  assert.equal(results[0].ok, false);
  assert.deepEqual(results[1], { ok: true, value: "p1" });
});
