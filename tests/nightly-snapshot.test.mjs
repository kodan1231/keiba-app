import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSqliteD1 } from "./helpers/sqlite-d1.mjs";
import { onRequestPost } from "../functions/api/cron/snapshot-dirty.js";
import { loadNightlyData, readSnapshotFile, applyDelta, buildSnapshot, writeSnapshotFile, SNAPSHOT_MAX_AGE_MS } from "../scripts/lib/d1-snapshot.mjs";

// 夜間の計算の races・race_results の写し(2026-12-21。scripts/lib/d1-snapshot.mjs・POST /api/cron/snapshot-dirty・トリガー trg_nsnap_*)

// schema.sql には無い(migration.sql が作る)ので足す
const withMigrations = (db) => { db.raw.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT)"); return db; };
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nsnap-")), "data.json.gz");

function setupDb() {
  const db = withMigrations(createSqliteD1());
  const ins = (sql, ...b) => db.raw.prepare(sql).run(...b);
  ins("INSERT OR IGNORE INTO schema_migrations (name) VALUES ('nightly_snapshot_dirty')");
  ins(`INSERT INTO races (id, race_date, track, race_number, entries, finish_order) VALUES (1, '2026-12-13', '中山', 1, '[]', '[1,2]')`);
  ins(`INSERT INTO races (id, race_date, track, race_number, entries) VALUES (2, '2026-12-13', '中山', 2, '[]')`);
  ins(`INSERT INTO race_results (id, race_id, horse_number, horse_name, horse_key, status, finish_position) VALUES (1, 1, 1, 'A', 'A', 'finished', 1)`);
  ins(`INSERT INTO race_results (id, race_id, horse_number, horse_name, horse_key, status, finish_position) VALUES (2, 1, 2, 'B', 'B', 'finished', 2)`);
  ins(`INSERT INTO race_results (id, race_id, horse_number, horse_name, horse_key, status, finish_position) VALUES (3, 2, 1, 'C', 'C', 'finished', 1)`);
  return { db, ins };
}
const dirtyRows = (db) => db.raw.prepare("SELECT race_id, claimed FROM cache_dirty WHERE tbl = 'nightly_snapshot' ORDER BY race_id").all().map((r) => [r.race_id, r.claimed]);
const claimVia = (db) => async (body) => {
  const res = await onRequestPost({ env: { DB: db }, request: new Request("https://x/api/cron/snapshot-dirty", { method: "POST", body: JSON.stringify(body) }), data: { isCron: true } });
  assert.equal(res.status, 200);
  return res.json();
};
const readersOf = (db) => ({
  readTable: async (table, cols) => (await db.prepare(`SELECT ${cols} FROM ${table} ORDER BY id`).all()).results,
  readByIds: async (sql, ids) => (await db.prepare(sql.replace("?IDS", ids.map(() => "?").join(","))).bind(...ids).all()).results,
});

test("トリガー: 写しに入れる列が変わったレースだけ控え、同じレースは1行にまとめる", () => {
  const { db, ins } = setupDb();
  assert.deepEqual(dirtyRows(db), [[1, 0], [2, 0]]); // 追加で控える
  db.raw.exec("DELETE FROM cache_dirty WHERE tbl = 'nightly_snapshot'");
  ins("UPDATE races SET entries = '[1]' WHERE id = 1"); // entries は写しに無い
  assert.deepEqual(dirtyRows(db), []);
  ins("UPDATE race_results SET time_text = '1:10.0' WHERE race_id = 1"); // 2行変わっても1行
  ins("UPDATE races SET weather = '晴' WHERE id = 1");
  assert.deepEqual(dirtyRows(db), [[1, 0]]);
  ins("DELETE FROM race_results WHERE id = 3");
  assert.deepEqual(dirtyRows(db), [[1, 0], [2, 0]]);
});

test("控えの API: 前の写しの印の行を消し、残りに今回の印を付けて返す。処理中に変わった行は 0 に戻って次も読む", async () => {
  const { db, ins } = setupDb();
  const claim = claimVia(db);
  assert.deepEqual((await claim({ release: null, claim: 100 })).race_ids.sort(), [1, 2]);
  assert.deepEqual(dirtyRows(db), [[1, 100], [2, 100]]);
  ins("UPDATE race_results SET time_text = '1:11.0' WHERE id = 1"); // 写しを作っている間に変わった
  assert.deepEqual(dirtyRows(db), [[1, 0], [2, 100]]);
  const r = await claim({ release: 100, claim: 200 }); // 次の回: 前の写し(100)に入れた 2 は消え、1 だけ読み直す
  assert.deepEqual(r.race_ids, [1]);
  assert.deepEqual(dirtyRows(db), [[1, 200]]);
  // この回の写しを保存できず、次の回が前の写し(100)を持ち帰った: 200 の行も読み直す
  assert.deepEqual((await claim({ release: 100, claim: 300 })).race_ids, [1]);
});

test("控えの API: マイグレーションの前は ready: false", async () => {
  const db = withMigrations(createSqliteD1());
  assert.deepEqual(await claimVia(db)({ release: null, claim: 1 }), { ok: true, ready: false, race_ids: [] });
});

test("loadNightlyData: 写しが無ければ全件を読んで保存し、次は変わったレースだけ読んで同じ内容になる", async () => {
  const { db, ins } = setupDb();
  const file = tmpFile();
  const r = readersOf(db);
  let reads = 0;
  const readTable = async (...a) => { reads++; return r.readTable(...a); };
  const base = { file, claimDirty: claimVia(db), readTable, readByIds: r.readByIds, log: () => {} };
  const first = await loadNightlyData({ ...base, now: 1000 });
  assert.equal(first.mode, "full");
  assert.equal(reads, 2);
  first.save();
  // 変更: 結果の書き換え・レースの追加・レースの削除
  ins("UPDATE race_results SET time_text = '1:12.3' WHERE id = 2");
  ins(`INSERT INTO races (id, race_date, track, race_number, entries) VALUES (3, '2026-12-14', '阪神', 1, '[]')`);
  ins(`INSERT INTO race_results (id, race_id, horse_number, horse_name, horse_key, status, finish_position) VALUES (4, 3, 1, 'D', 'D', 'finished', 1)`);
  ins("DELETE FROM races WHERE id = 2");
  const second = await loadNightlyData({ ...base, now: 2000 });
  assert.equal(second.mode, "delta");
  assert.equal(reads, 2); // 全件は読んでいない
  assert.deepEqual(second.changed > 0, true);
  const full = { races: await r.readTable("races", "id, race_date, race_number, track, course_type, distance, track_condition, weather, finish_order, race_name, class_flags, payouts"), results: await r.readTable("race_results", "id, horse_key, horse_name, race_id, status, finish_position, time_text, corner_positions, final_furlong_time, horse_number, jockey, sex_age, weight_carried, body_weight, body_weight_change, win_popularity, win_odds") };
  assert.deepEqual([...second.races.values()], full.races);
  assert.deepEqual(second.results, full.results);
  assert.deepEqual([...second.races.keys()], [1, 3]);
});

test("loadNightlyData: 控えが使えないときは全件を読み、写しを保存しない", async () => {
  const { db } = setupDb();
  const file = tmpFile();
  const r = readersOf(db);
  const res = await loadNightlyData({ file, claimDirty: async () => { throw new Error("HTTP 500"); }, ...r, log: () => {} });
  assert.equal(res.mode, "full");
  assert.equal(res.save, null);
});

test("readSnapshotFile: 形が違う・7日を超えた写しは使わない", () => {
  const file = tmpFile();
  const races = new Map([[1, { id: 1, race_date: "2026-12-13" }]]);
  writeSnapshotFile(file, buildSnapshot({ races, results: [], token: 5, fullAt: new Date(0).toISOString(), now: 0 }));
  assert.ok(readSnapshotFile(file, SNAPSHOT_MAX_AGE_MS - 1).snap);
  assert.equal(readSnapshotFile(file, SNAPSHOT_MAX_AGE_MS + 1).snap, null);
  assert.equal(readSnapshotFile(file + ".none").reason, "写しが無い");
});

test("applyDelta: 変わったレースの行を入れ替え、id の順に並べる", () => {
  const snap = buildSnapshot({
    races: new Map([[1, { id: 1, track: "中山" }], [2, { id: 2, track: "中山" }]]),
    results: [{ id: 1, race_id: 1, horse_key: "A" }, { id: 2, race_id: 2, horse_key: "B" }, { id: 3, race_id: 2, horse_key: "C" }],
    token: 1, fullAt: new Date().toISOString(),
  });
  const { races, results } = applyDelta(snap, [2], [{ id: 2, track: "阪神" }], [{ id: 5, race_id: 2, horse_key: "B2" }]);
  assert.equal(races.get(2).track, "阪神");
  assert.deepEqual(results.map((x) => [x.id, x.horse_key]), [[1, "A"], [5, "B2"]]);
});
