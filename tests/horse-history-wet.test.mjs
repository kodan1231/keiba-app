import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { onRequestGet } from "../functions/api/races/[id]/horse-history.js";

// 馬柱の API の道悪(?wet=1。2026-12-24): schema.sql を流した node:sqlite で D1 の prepare/bind/first/all をまねる
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const D1 = {
    prepare(sql) {
      const mk = (a) => ({ first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }), run: async () => db.prepare(sql).run(...a) });
      return { bind: (...a) => mk(a), ...mk([]) };
    },
    batch: async (sts) => Promise.all(sts.map((s) => s.run())),
  };
  return { db, D1 };
}

test("horse-history ?wet=1: 良以外の走だけ新しい順に5走、度数は5走に絞る前の全部(取消は数えない)", async () => {
  const { db, D1 } = fakeD1();
  const ins = db.prepare("INSERT INTO races (id, race_date, track, race_number, race_name, course_type, distance, track_condition, entries) VALUES (?,?,?,?,?,?,?,?,?)");
  // 古い順。良・馬場なしは除く。稍・不 の略記も道悪
  const runs = [["良", "芝", 1], ["稍重", "芝", 2], ["重", "ダート", 5], ["不良", "ダート", 3], ["稍", "芝", 1], [null, "芝", 4], ["重", "芝", null], ["不", "障害", 7]];
  runs.forEach(([c, ct], i) => ins.run(i + 1, `2026-0${1 + Math.floor(i / 3)}-1${i % 3}`, "中山", 1, `R${i}`, ct, 1600, c, "[]"));
  ins.run(100, "2026-12-27", "中山", 11, "今回", "芝", 2000, null, JSON.stringify([{ horse_name: "テストウマ", horse_number: 1 }]));
  const rr = db.prepare("INSERT INTO race_results (race_id, horse_name, horse_key, status, finish_position) VALUES (?,?,?,?,?)");
  runs.forEach(([, , pos], i) => rr.run(i + 1, "テストウマ", "テストウマ", pos == null ? "scratched" : "finished", pos));
  const res = await onRequestGet({ env: { DB: D1 }, params: { id: "100" }, request: new Request("http://x/api/races/100/horse-history?wet=1"), data: {} });
  const j = await res.json();
  const list = Object.values(j.history)[0];
  assert.deepEqual(list.map((r) => r.track_condition), ["不", "重", "稍", "不良", "重"]);
  assert.deepEqual(Object.values(j.wet_summary)[0], { 障害: [0, 0, 0, 1], 芝: [1, 1, 0, 0], ダート: [0, 0, 1, 1] });
});
