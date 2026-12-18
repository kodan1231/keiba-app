import { test } from "node:test";
import assert from "node:assert/strict";
import { raceAuditCodes, computeRaceAudit, computeTicketAudit, AUDIT_LIST_MAX } from "../functions/api/_lib/data-audit.js";

const PAY = JSON.stringify({ win: [{ combo: "1", payout: 300 }] });
const FO = JSON.stringify([1, 2, 3]);
const race = (id, o = {}) => ({ id, race_date: "2026-12-01", track: "中山", race_number: id, course_type: "芝", distance: 1600, track_condition: "良", weather: "晴", finish_order: FO, payouts: PAY, ...o });
const full = (race_id, o = {}) => ({ race_id, status: "finished", jockey: "騎手", time_text: "1:34.5", corner_positions: "1-1", final_furlong_time: 34.5, win_popularity: 1, body_weight: 480, win_odds: 2.5, ...o });

test("不足の無いレースは数えない", () => {
  const a = computeRaceAudit(new Map([[1, race(1)]]), [full(1)], "2026-12-12");
  assert.deepEqual(a.counts, {});
  assert.deepEqual(a.lists, {});
});

test("結果の有無・全着順の有無・払戻と着順の片方だけ", () => {
  const races = new Map([
    [1, race(1, { finish_order: null, payouts: null })], // 何も無い
    [2, race(2)], // 着順・払戻はあるが全着順なし
    [3, race(3, { payouts: null })], // 着順だけ
    [4, race(4, { finish_order: "[]" })], // 払戻だけ
  ]);
  const a = computeRaceAudit(races, [full(3), full(4)], "2026-12-12");
  assert.equal(a.counts.no_result.races, 1);
  assert.equal(a.counts.no_full_result.races, 1);
  assert.equal(a.counts.no_payout.races, 1);
  assert.equal(a.counts.no_finish.races, 1);
});

test("今日以降と海外は見ない", () => {
  const races = new Map([
    [1, race(1, { race_date: "2026-12-12", finish_order: null, payouts: null })],
    [2, race(2, { track: "シャティン(香港)", finish_order: null, payouts: null })],
  ]);
  assert.deepEqual(computeRaceAudit(races, [], "2026-12-12").counts, {});
});

test("全着順の空欄は完走した馬だけ(騎手は全馬)", () => {
  const races = new Map([[1, race(1)], [2, race(2, { track: "大井" })]]);
  const results = [
    full(1, { status: "cancelled", time_text: null, corner_positions: null, win_odds: null }),
    full(1, { win_odds: null }),
    full(2, { jockey: "" }),
  ];
  const a = computeRaceAudit(races, results, "2026-12-12");
  assert.deepEqual(Object.keys(a.counts).sort(), ["missing_jockey", "missing_odds"]);
  assert.deepEqual(a.counts.missing_odds, { races: 1, jra: 1, local: 0, kaisai: 1 });
  assert.deepEqual(a.counts.missing_jockey, { races: 1, jra: 0, local: 1, kaisai: 1 });
  assert.deepEqual(a.lists.missing_jockey, [["2026-12-01", "大井", 1, [2]]]);
});

test("一覧は開催ごと・新しい順・上限まで", () => {
  const races = new Map();
  let id = 1;
  for (let d = 0; d < AUDIT_LIST_MAX + 5; d++) {
    const date = new Date(Date.UTC(2024, 0, 1) + d * 86400000).toISOString().slice(0, 10);
    for (const r of [3, 1]) { races.set(id, race(id, { race_date: date, race_number: r, weather: null })); id++; }
  }
  const a = computeRaceAudit(races, [], "2026-12-12");
  const l = a.lists.missing_weather;
  assert.equal(a.counts.missing_weather.races, (AUDIT_LIST_MAX + 5) * 2);
  assert.equal(a.counts.missing_weather.kaisai, AUDIT_LIST_MAX + 5);
  assert.equal(l.length, AUDIT_LIST_MAX);
  assert.ok(l[0][0] > l[1][0]);
  assert.deepEqual(l[0][3], [1, 3]);
});

test("払戻が未確定の購入: レースの払戻があるものだけ・開催ごと", () => {
  const tickets = [
    { race_id: 10, payout: null }, { race_id: 10, payout: null }, { race_id: 11, payout: null },
    { race_id: 12, payout: 0 }, { race_id: 13, payout: null },
  ];
  const raceRows = [
    { id: 10, race_date: "2026-08-16", track: "大井", race_number: 7, payouts: PAY },
    { id: 11, race_date: "2026-08-16", track: "大井", race_number: 3, payouts: PAY },
    { id: 13, race_date: "2026-08-17", track: "中山", race_number: 1, payouts: null }, // 結果待ち
  ];
  const t = computeTicketAudit(tickets, raceRows);
  assert.deepEqual(t.counts.pending_payout, { races: 2, jra: 0, local: 2, kaisai: 1, tickets: 3 });
  assert.deepEqual(t.lists.pending_payout, [["2026-08-16", "大井", 1, [3, 7]]]);
  assert.deepEqual(t.race_ids.sort(), [10, 11]);
  assert.deepEqual(computeTicketAudit([], raceRows), { counts: {}, lists: {}, race_ids: [] });
});

test("データ点検: レースごとの不足(まとめて取り込みの結果の欄。夜間の点検と同じ規則・AUDIT_CHECKS の並び)", () => {
  const payouts = JSON.stringify({ win: [{ combo: "1", payout: 200 }] });
  const ok = { id: 1, track: "大井", course_type: "ダート", distance: 1200, track_condition: "良", weather: "晴", finish_order: "[1,2,3]", payouts };
  const races = [
    ok,
    { ...ok, id: 2, weather: null },
    { id: 3, track: "大井", course_type: "ダート", distance: 1200, track_condition: null, weather: null, finish_order: null, payouts: null },
    { ...ok, id: 4 },
  ];
  const row = { status: "finished", jockey: "森泰斗", time_text: "1:12.3", corner_positions: "1-1", final_furlong_time: 37.0, win_popularity: 1, body_weight: 480, win_odds: 2.1 };
  const results = [
    { ...row, race_id: 1 }, { ...row, race_id: 1, status: "scratched", time_text: null, body_weight: null },
    { ...row, race_id: 2, body_weight: null },
  ];
  const a = raceAuditCodes(races, results);
  assert.deepEqual(a[1], []);
  assert.deepEqual(a[2], ["missing_body", "missing_weather"]);
  assert.deepEqual(a[3], ["no_result", "missing_condition", "missing_weather"]);
  assert.deepEqual(a[4], ["no_full_result"]);
});

test("データ点検: 取りやめのレース(payouts.race_cancelled)は点検しない", () => {
  const cancelled = race(1, { finish_order: null, payouts: JSON.stringify({ race_cancelled: true }) });
  const a = computeRaceAudit(new Map([[1, cancelled]]), [], "2026-12-16");
  assert.deepEqual(a.counts, {});
  assert.deepEqual(raceAuditCodes([cancelled], []), { 1: [] });
});

test("データ点検: 元のページに馬体重が無い馬(body_weight_change が「計不」「不明」)は馬体重の不足に数えない", () => {
  const r = race(1);
  const a = raceAuditCodes([r], [full(1, { body_weight: null, body_weight_change: "不明" }), full(1, { body_weight: null, body_weight_change: "計不" })]);
  assert.deepEqual(a[1], []);
  const b = raceAuditCodes([r], [full(1, { body_weight: null, body_weight_change: null })]);
  assert.deepEqual(b[1], ["missing_body"]);
});

test("データ点検: 不足のあるレースの id の一覧(race_ids。「点検し直す」が調べ直す対象)", () => {
  const races = new Map([[1, race(1)], [2, race(2, { weather: null })], [3, race(3)], [4, race(4)]]);
  const a = computeRaceAudit(races, [full(1), full(2), full(3, { body_weight: null }), full(4, { win_odds: null })], "2026-12-16");
  // 単勝オッズだけの不足(4)は数えるが、調べ直す対象には入れない(2026-12-17)
  assert.equal(a.counts.missing_odds.races, 1);
  assert.deepEqual(a.race_ids, [2, 3]);
});

test("pruneRaceAudit: 不足が無くなったレースを一覧・件数・race_ids から外す(足しはしない)", async () => {
  const { pruneRaceAudit } = await import("../functions/api/_lib/data-audit.js");
  const part = {
    counts: { missing_corner: { races: 2, jra: 2, local: 0, kaisai: 1 }, missing_odds: { races: 1, jra: 1, local: 0, kaisai: 1 }, missing_time: { races: 1, jra: 0, local: 1, kaisai: 1 } },
    lists: {
      missing_corner: [["2025-05-24", "新潟", 0, [9, 10]]],
      missing_odds: [["2025-05-24", "新潟", 0, [9]]],
      missing_time: [["2025-06-01", "大井", 1, [3]]],
    },
    race_ids: [100, 101, 200],
  };
  // 新潟9R(id 100): 通過順は直った、単勝オッズは空のまま
  assert.equal(pruneRaceAudit(part, [{ id: 100, race_date: "2025-05-24", track: "新潟", race_number: 9, codes: ["missing_odds"] }]), true);
  assert.deepEqual(part.lists.missing_corner, [["2025-05-24", "新潟", 0, [10]]]);
  assert.deepEqual(part.counts.missing_corner, { races: 1, jra: 1, local: 0, kaisai: 1 });
  assert.deepEqual(part.lists.missing_odds, [["2025-05-24", "新潟", 0, [9]]]); // 残っている不足は外さない
  assert.deepEqual(part.race_ids, [101, 200]); // 単勝オッズだけなら race_ids からは外す
  // 大井3R(id 200): 全部直った → 開催ごと・項目ごと消える
  assert.equal(pruneRaceAudit(part, [{ id: 200, race_date: "2025-06-01", track: "大井", race_number: 3, codes: [] }]), true);
  assert.equal(part.lists.missing_time, undefined);
  assert.equal(part.counts.missing_time, undefined);
  assert.deepEqual(part.race_ids, [101]);
  // 一覧に無いレース・まだ不足があるレースは何も変えない
  assert.equal(pruneRaceAudit(part, [{ id: 101, race_date: "2025-05-24", track: "新潟", race_number: 10, codes: ["missing_corner"] }]), false);
  assert.equal(pruneRaceAudit(part, [{ id: 999, race_date: "2020-01-01", track: "東京", race_number: 1, codes: [] }]), false);
});
