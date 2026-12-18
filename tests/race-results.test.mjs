import { test } from "node:test";
import assert from "node:assert/strict";
import { upsertRaceResultsBulk } from "../functions/api/_lib/race-results.js";

// D1 の代わり。SELECT は空、batch は文ごとに changes を返す(changesOf(何番目の文) で決める)
function fakeDb(changesOf) {
  let n = 0;
  const stmt = () => ({ bind() { return this; }, async all() { return { results: [] }; } });
  return {
    prepare: () => stmt(),
    async batch(list) { return list.map(() => ({ meta: { changes: changesOf(n++) } })); },
  };
}

const rec = (horse_number) => ({ horse_number, horse_name: `馬${horse_number}`, status: "finished", finish_position: horse_number });

test("全着順の行が書き換わったレースだけを changedRaceIds に返す", async () => {
  // レース10の2行は変わらず(0)、レース20の2行目だけ変わった(1)
  const db = fakeDb((i) => (i === 3 ? 1 : 0));
  const r = await upsertRaceResultsBulk(db, [
    { raceId: 10, records: [rec(1), rec(2)] },
    { raceId: 20, records: [rec(1), rec(2)] },
  ]);
  assert.equal(r.updated, 4);
  assert.deepEqual(r.changedRaceIds, [20]);
});

test("対象が無ければ空", async () => {
  const r = await upsertRaceResultsBulk(fakeDb(() => 0), []);
  assert.deepEqual(r, { updated: 0, changedRaceIds: [] });
});
