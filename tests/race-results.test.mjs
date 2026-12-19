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

test("rowWouldChange: UPSERT と同じ規則で、書き換わるときだけ true", async () => {
  const { rowWouldChange } = await import("../functions/api/_lib/race-results.js");
  const base = { status: "finished", finish_position: 3, horse_name: "馬A", time_text: "1:35.2", corner_positions: "3-3", body_weight: 480, win_odds: 5.2 };
  // 取り込んだ側に無い列(null)は今の値を残すので変わらない
  assert.equal(rowWouldChange(base, { status: "finished", finish_position: 3, horse_name: "馬A", time_text: "1:35.2", corner_positions: null, body_weight: null, win_odds: null }), false);
  // 残す列の値が違う
  assert.equal(rowWouldChange(base, { status: "finished", finish_position: 3, body_weight: 482 }), true);
  // 今は空の列に値が入る
  assert.equal(rowWouldChange({ ...base, body_weight: null }, { status: "finished", finish_position: 3, body_weight: 480 }), true);
  // 着順・状態はいつも取り込んだ値(null でも変わる)
  assert.equal(rowWouldChange(base, { status: "cancelled", finish_position: null }), true);
  // 型が違えば「変わる」とみなす(SQL 側で比べ直す)
  assert.equal(rowWouldChange(base, { status: "finished", finish_position: 3, body_weight: "480" }), true);
});

test("値が同じ既存の行は文を送らない", async () => {
  const existing = { race_id: 10, horse_number: 1, status: "finished", finish_position: 1, horse_name: "馬1", horse_key: "馬1", waku_number: null, incident_note: null };
  let sent = 0;
  const db = {
    prepare: () => ({ bind() { return this; }, async all() { return { results: [existing] }; } }),
    async batch(list) { sent += list.length; return list.map(() => ({ meta: { changes: 1 } })); },
  };
  const r = await upsertRaceResultsBulk(db, [{ raceId: 10, records: [rec(1), rec(2)] }]);
  assert.equal(sent, 1); // 馬番1は同じ値なので送らず、新しい馬番2だけ
  assert.deepEqual(r.changedRaceIds, [10]);
});
