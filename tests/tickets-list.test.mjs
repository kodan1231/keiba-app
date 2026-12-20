import { test } from "node:test";
import assert from "node:assert/strict";
import { createSqliteD1 } from "./helpers/sqlite-d1.mjs";
import { onRequestGet } from "../functions/api/tickets/index.js";

// 購入一覧(GET /api/tickets。2026-12-19): 全件はレース一覧のキャッシュから、1レース分は races の JOIN から、レース側の項目を同じ形で付ける
function setup() {
  const db = createSqliteD1();
  const ins = (sql, ...b) => db.raw.prepare(sql).run(...b);
  ins("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'u', 'x')");
  // 1: 着順・払戻あり 2: 取りやめ 3: 結果なし(払戻は返還の記録だけ)
  ins(`INSERT INTO races (id, race_date, track, race_number, race_name, race_base_name, course_type, distance, class_flags, entries, finish_order, payouts)
       VALUES (1, '2026-12-13', '中山', 11, 'テストS', 'テストS', '芝', 1600, 'G3', '[]', '[13,12,8,1]', '{"tan":[{"numbers":[13],"rate":350}],"refunds":[]}')`);
  ins(`INSERT INTO races (id, race_date, track, race_number, race_name, course_type, distance, entries, finish_order, payouts)
       VALUES (2, '2026-12-14', '高知', 5, '一般', 'ダート', 1300, '[]', NULL, '{"race_cancelled":true}')`);
  ins(`INSERT INTO races (id, race_date, track, race_number, race_name, course_type, distance, entries, finish_order, payouts)
       VALUES (3, '2026-12-20', '中山', 1, '未勝利', 'ダート', 1200, '[]', NULL, '{"refunds":[{"numbers":[3]}]}')`);
  for (const [id, raceId] of [[1, 1], [2, 1], [3, 2], [4, 3]]) {
    ins(`INSERT INTO tickets (id, user_id, group_id, race_id, race_date, track, race_number, bet_type, selections, amount)
         SELECT ?, 1, 'g', id, race_date, track, race_number, 'tan', '[{"horse_number":1}]', 100 FROM races WHERE id = ?`, id, raceId);
  }
  return db;
}

const get = async (db, qs = "") => {
  const res = await onRequestGet({ env: { DB: db }, request: new Request(`https://x/api/tickets${qs}`), data: { userId: 1 } });
  return res.json();
};
const raceFields = (t) => ({
  race_course_type: t.race_course_type, race_distance: t.race_distance, race_base_name: t.race_base_name,
  race_finish_order: t.race_finish_order, race_cancelled: t.race_cancelled, race_settled: t.race_settled, race_category: t.race_category,
});

test("全件: レース側の項目(上位3頭・取りやめ・確定・コース)を付け、払戻の JSON は返さない", async () => {
  const db = setup();
  const items = await get(db);
  assert.equal(items.length, 4);
  const byId = new Map(items.map((t) => [t.id, t]));
  assert.deepEqual(raceFields(byId.get(1)), {
    race_course_type: "芝", race_distance: 1600, race_base_name: "テストS",
    race_finish_order: "[13,12,8]", race_cancelled: false, race_settled: true, race_category: byId.get(1).race_category,
  });
  assert.equal(byId.get(3).race_cancelled, true);
  assert.equal(byId.get(3).race_settled, true);
  assert.equal(byId.get(3).race_finish_order, null);
  assert.equal(byId.get(4).race_settled, false); // 返還の記録だけは確定ではない
  assert.equal(byId.get(4).race_cancelled, false);
  for (const t of items) assert.equal("race_payouts" in t, false);
});

test("1レース分(JOIN)と全件(キャッシュ)で、レース側の項目が同じ", async () => {
  const db = setup();
  const all = new Map((await get(db)).map((t) => [t.id, t]));
  for (const raceId of [1, 2, 3]) {
    for (const t of await get(db, `?race_id=${raceId}`)) {
      assert.deepEqual(raceFields(t), raceFields(all.get(t.id)), `race ${raceId} ticket ${t.id}`);
    }
  }
});
