// 中央の「推」(2027-01-01。functions/api/_lib/push-pick.js。docs/design/screens.md「中央の推は1日1競馬場で最大2レース」)
import { test } from "node:test";
import assert from "node:assert/strict";
import { pushFeaturesOf, fitPushModel, pushProbOf, choosePushes, buildPushModel, PUSH_MIN } from "../functions/api/_lib/push-pick.js";
import { dayPushesOf } from "../functions/api/_lib/bet-advice-marks.js";
import { raceSignalPending, loadDaySignals, backfillPastRaceSignals } from "../functions/api/_lib/race-signals.js";
import { createSqliteD1 } from "./helpers/sqlite-d1.mjs";

test("choosePushes: 日×競馬場ごとに見込みの高い順で最大2つ。下限未満・非推奨は除く", () => {
  const r = (id, p, o = {}) => ({ id, day: "d|中山", p, ng: false, ready: true, ...o });
  assert.deepEqual([...choosePushes([r(1, 0.81), r(2, 0.9), r(3, 0.95, { ng: true }), r(4, 0.85), r(5, 0.99, { day: "d|阪神" })])].sort(), [2, 4, 5]);
  assert.equal(choosePushes([r(1, PUSH_MIN - 0.01), r(2, 0)]).size, 0);
  assert.deepEqual([...choosePushes([r(9, 0.9), r(3, 0.9), r(5, 0.9)])], [3, 5]); // 同じ見込みは id の小さい順
  // 計算待ちのある競馬場だけ、まだ選ばない
  assert.deepEqual([...choosePushes([r(1, 0.9), r(2, 0, { ready: false }), r(5, 0.9, { day: "d|阪神" })])], [5]);
  assert.equal(choosePushes(null).size, 0);
});

test("pushFeaturesOf・pushProbOf: 式が無ければ null、出せないレースは 0", () => {
  assert.equal(pushFeaturesOf([1, 2, 3, 4]), null);
  assert.equal(pushFeaturesOf([1, 2, 3, 4, NaN]), null);
  const f = pushFeaturesOf(Array(10).fill(0));
  assert.deepEqual(f.slice(0, 2), [1, 1]);
  assert.ok(Math.abs(f[2] - 0.3) < 1e-9);
  assert.equal(pushProbOf(null, Array(10).fill(0)), null);
  assert.equal(pushProbOf({ w: [0, 0, 0] }, [1, 2]), 0);
  assert.equal(pushProbOf({ w: [0, 0, 0] }, Array(10).fill(0)), 0.5);
});

// 上位3頭の見込み t が高いほど当たる作り物のレース
const rowsOf = (months) => months.flatMap((ym, m) => Array.from({ length: 400 }, (_, i) => {
  const t = (i % 20) / 20, hit = (Math.floor(i / 20) * 7) % 20 < t * 20;
  return { id: m * 1000 + i, date: `${ym}-${String(1 + (i % 28)).padStart(2, "0")}`, day: `${ym}-${i % 28}|中山`, f: [1, 1.2, t], hit, ret: hit ? 1 : 0, ng: false };
}));

test("fitPushModel・buildPushModel: 当たりやすいほど見込みが高く、成績はその月より前の式だけで数える", () => {
  assert.equal(fitPushModel([]), null);
  const rows = rowsOf(["2026-01", "2026-02", "2026-03"]);
  const b = buildPushModel(rows);
  assert.ok(b.w[2] > 0);
  assert.equal(b.races, 1200);
  assert.equal(b.check.days, 56); // 最初の月は前の式が無いので数えない
  assert.ok(b.check.races > 0 && b.check.races <= 112);
  assert.ok(b.check.hit > 80);
  assert.equal(buildPushModel(rows.slice(0, 100)), null);
  // 最後の月の結果を変えても、それより前の月に選ぶレースは変わらない(数は同じ)
  const flipped = rows.map((r) => (r.date.startsWith("2026-03") ? { ...r, hit: !r.hit, ret: r.ret ? 0 : 1 } : r));
  assert.equal(buildPushModel(flipped).check.races, b.check.races);
  // 選び方は hit、成績は ret(推の買い目)で決まる
  const other = buildPushModel(rows.map((r) => ({ ...r, ret: 0 })));
  assert.deepEqual([other.w, other.check.races, other.check.hit], [b.w, b.check.races, 0]);
});

test("dayPushesOf: 中央の平地だけ。非推奨の組・自信度なし・式なしは選ばない", () => {
  const race = (id, o = {}) => ({ id, race_date: "2026-12-27", track: "中山", course_type: "芝", ...o });
  const saved = new Map([[1, { signals: "", conf: "中", push_p: 0.9 }], [2, { signals: "硬", conf: "高", push_p: 0.95 }], [3, { signals: "", conf: "", push_p: 0.95 }],
    [4, { signals: "", conf: "中", push_p: 0.95 }], [5, { signals: "", conf: "中", push_p: 0.95 }], [6, { signals: "荒", conf: "低", push_p: 0.85 }]]);
  const races = [race(1), race(2), race(3), race(4, { course_type: "障害" }), race(5, { track: "大井" }), race(6)];
  const table = { push: { w: [0, 0, 0] }, actual: { cells: { "jra|硬|高": { n: 50, a: 1000, p: 500, hit: 5 } } } };
  const of = (t) => [...dayPushesOf({ table: t }, races, (id) => saved.get(id), () => false)];
  assert.deepEqual(of(table), [1, 6]);
  assert.deepEqual(of({ ...table, push: null }), []);
});

test("raceSignalPending・保存: push_p が空の中央のレースは式があるときだけ計算し直す。過去の書き直しで見込みも入る", async () => {
  const db = createSqliteD1();
  const entries = JSON.stringify(Array.from({ length: 8 }, (_, i) => ({ horse_number: i + 1, horse_name: `馬${i + 1}` })));
  db.raw.prepare("INSERT INTO races (id, race_date, track, race_number, course_type, distance, entries) VALUES (1, '2026-12-27', '中山', 1, '芝', 1600, ?)").run(entries);
  await backfillPastRaceSignals(db, [[1, "硬", "高", 0.87]]);
  const s = (await loadDaySignals(db, "2026-12-27")).get(1);
  assert.deepEqual([s.signals, s.conf, s.push_p], ["硬", "高", 0.87]);
  const race = (await db.prepare("SELECT * FROM races WHERE id = 1").first());
  const ctx = { table: { push: { w: [0] } } }, day = "2026-12-27";
  const fresh = { ...s, computed_on: day };
  assert.equal(raceSignalPending(ctx, race, fresh, day), false);
  assert.equal(raceSignalPending(ctx, race, { ...fresh, push_p: null }, day), true);
  assert.equal(raceSignalPending({ table: {} }, race, { ...fresh, push_p: null }, day), false);
  assert.equal(raceSignalPending(ctx, race, { ...fresh, push_p: null }, "2026-12-28"), false); // 過去の日
});
