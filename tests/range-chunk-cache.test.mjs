import { test } from "node:test";
import assert from "node:assert/strict";
import { createSqliteD1 } from "./helpers/sqlite-d1.mjs";
import { loadRangeChunks, RANGE_SIZE } from "../functions/api/_lib/range-chunk-cache.js";

// 範囲キャッシュの大きな作り直し(2026-12-28 障害の対策。docs/design/ops.md「範囲キャッシュの作り直し」)
const TABLE = "race_time_cache";
const RANGES = 45;

function setup() {
  const db = createSqliteD1();
  const ins = db.raw.prepare("INSERT INTO races (id, race_date, track, race_number, entries) VALUES (?, '2026-01-01', '東京', ?, '[]')");
  db.raw.exec("BEGIN");
  for (let id = 1; id <= RANGES * RANGE_SIZE - 1; id += 50) ins.run(id, id);
  db.raw.exec("COMMIT");
  db.raw.exec("DELETE FROM cache_dirty");
  return db;
}
// 範囲ごとに { n: その範囲を作った回数 } を返す作り方。fail が呼ばれた回数と同じなら投げる
function builder({ failAt = -1 } = {}) {
  const calls = [];
  const build = async (_db, indices) => {
    calls.push(indices);
    if (calls.length === failAt) throw new Error("timeout");
    return new Map((indices || []).map((i) => [i, { r: [i] }]));
  };
  return { build, calls };
}
const savedVersions = (db) => db.raw.prepare(`SELECT chunk_index, payload FROM ${TABLE} ORDER BY chunk_index`).all().map((r) => JSON.parse(r.payload).v);
const putOld = (db, v) => {
  const ins = db.raw.prepare(`INSERT INTO ${TABLE} (chunk_index, payload, updated_at) VALUES (?, ?, 'old')`);
  for (let i = 0; i < RANGES; i++) ins.run(i, JSON.stringify({ v, r: [i], old: true }));
};

test("版が変わったら、範囲を20ずつ読んで読んだ分をすぐ保存する(表を丸ごと1回で作り直さない)", async () => {
  const db = setup();
  putOld(db, 1);
  const { build, calls } = builder();
  const out = await loadRangeChunks(db, TABLE, build, { version: 2 });
  assert.equal(out.length, RANGES);
  assert.deepEqual(calls.map((c) => c.length), [20, 20, 5]);
  assert.ok(calls.every((c) => Array.isArray(c))); // 全件(null)では読まない
  assert.ok(savedVersions(db).every((v) => v === 2));
  // 印は終わったら外す
  assert.equal(db.raw.prepare("SELECT value FROM app_settings WHERE key = ?").get(`rebuild_lease:${TABLE}`).value, "0");
});

test("作り直しが途中で失敗しても、保存した範囲は残り、次の読み込みは残りだけ作る", async () => {
  const db = setup();
  putOld(db, 1);
  const first = builder({ failAt: 2 });
  await assert.rejects(loadRangeChunks(db, TABLE, first.build, { version: 3 }));
  const vs = savedVersions(db);
  assert.equal(vs.filter((v) => v === 3).length, 20); // 1組目は保存済み
  const second = builder();
  const out = await loadRangeChunks(db, TABLE, second.build, { version: 3 });
  assert.equal(out.length, RANGES);
  assert.deepEqual(second.calls.map((c) => c.length), [20, 5]); // 残りの25範囲だけ
});

test("staleOk の表は1回のリクエストで40範囲まで作り直し、残りは古い版を使って次のリクエストで続ける", async () => {
  const db = setup();
  putOld(db, 1);
  const a = builder();
  const out = await loadRangeChunks(db, TABLE, a.build, { version: 7, staleOk: true });
  assert.deepEqual(a.calls.map((c) => c.length), [20, 20]);
  assert.equal(out.length, RANGES);
  assert.equal(out.filter((p) => p.old).length, 5);
  await new Promise((r) => setTimeout(r, 3100)); // 同じ実行環境の使い回し(3秒)を過ぎてから
  const b = builder();
  const out2 = await loadRangeChunks(db, TABLE, b.build, { version: 7, staleOk: true });
  assert.deepEqual(b.calls.map((c) => c.length), [5]);
  assert.ok(out2.every((p) => p.v === 7));
});

test("ほかが作り直し中(印あり)なら、staleOk の表は古い版をそのまま使い、作り直さない", async () => {
  const db = setup();
  putOld(db, 1);
  db.raw.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, 'x')").run(`rebuild_lease:${TABLE}`, String(Date.now() + 60000));
  const { build, calls } = builder();
  const out = await loadRangeChunks(db, TABLE, build, { version: 4, staleOk: true });
  assert.equal(calls.length, 0);
  assert.equal(out.length, RANGES);
  assert.ok(out.every((p) => p.old === true));
  // staleOk でない表は今までどおり作る
  const other = builder();
  const out2 = await loadRangeChunks(db, TABLE, other.build, { version: 5 });
  assert.equal(other.calls.length, 3);
  assert.ok(out2.every((p) => p.v === 5));
});

test("書き込めない DB(夜間の計算・手元の診断の読み取り専用の鍵)は印が取れないので、staleOk の表は古い版を使い全件を読まない", async () => {
  const db = setup();
  putOld(db, 1);
  const ro = {
    ...db,
    prepare: (sql) => {
      const s = db.prepare(sql);
      const wrap = (x) => ({ ...x, bind: (...b) => wrap(x.bind(...b)), run: async () => { throw new Error("D1 7500: permission"); } });
      return /^\s*(SELECT|WITH)\b/i.test(sql) ? s : wrap(s);
    },
    batch: async () => { throw new Error("D1 7500: permission"); },
  };
  const { build, calls } = builder();
  const out = await loadRangeChunks(ro, TABLE, build, { version: 6, staleOk: true });
  assert.equal(calls.length, 0);
  assert.equal(out.length, RANGES);
});
