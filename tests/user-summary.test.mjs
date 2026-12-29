import { test } from "node:test";
import assert from "node:assert/strict";
import { computeUserSummaries, buildSummaryRaceInfo } from "../functions/api/_lib/user-summary.js";

// 1レース: 1番人気(1番)が2着、2番人気(2番)が1着、5番人気(3番)が3着、10番人気(4番)が4着
const races = new Map([[10, { track: "東京", race_name: "テスト", class_flags: "", payouts: JSON.stringify({ fuku: [{ combo: [1], rate: 120 }, { combo: [2], rate: 110 }, { combo: [3], rate: 300 }], wide: [{ combo: [1, 2], rate: 150 }, { combo: [1, 3], rate: 500 }, { combo: [2, 3], rate: 400 }] }) }],
  [11, { track: "大井", race_name: "東京大賞典(G1)", class_flags: "", payouts: JSON.stringify({ fuku: [{ combo: [5], rate: 130 }], wide: [] }) }]]);
const results = [
  { race_id: 10, horse_number: 1, status: "finished", finish_position: 2, win_popularity: 1 },
  { race_id: 10, horse_number: 2, status: "finished", finish_position: 1, win_popularity: 2 },
  { race_id: 10, horse_number: 3, status: "finished", finish_position: 3, win_popularity: 5 },
  { race_id: 10, horse_number: 4, status: "finished", finish_position: 4, win_popularity: 10 },
  { race_id: 11, horse_number: 1, status: "finished", finish_position: 6, win_popularity: 1 },
  { race_id: 11, horse_number: 5, status: "finished", finish_position: 1, win_popularity: 4 },
];
const sel = (...n) => JSON.stringify(n.map((h) => ({ horse_number: h })));
test("総括: 軸・券種・試算を数える", () => {
  const info = buildSummaryRaceInfo(races, results, null);
  assert.equal(info.get(11).graded, true); // 地方は名前の G1 で重賞
  const tickets = [
    { user_id: 1, race_id: 10, race_date: "2026-12-20", track: "東京", race_number: 11, bet_type: "fuku", amount: 1000, payout: 1200, selections: sel(1) },
    { user_id: 1, race_id: 10, race_date: "2026-12-20", track: "東京", race_number: 11, bet_type: "sanrenpuku", amount: 100, payout: 0, selections: sel(1, 2, 4) },
    { user_id: 1, race_id: 11, race_date: "2026-08-01", track: "大井", race_number: 11, bet_type: "tan", amount: 500, payout: 0, selections: sel(1) },
    { user_id: 1, race_id: 11, race_date: "2026-08-01", track: "大井", race_number: 11, bet_type: "tan", amount: 500, payout: null, selections: sel(5) }, // 未確定は除く
    { user_id: 1, race_id: 10, race_date: "2026-12-20", track: "東京", race_number: 11, bet_type: "tan", amount: 100, payout: 100, refunded: 1, selections: sel(9) }, // 返還は除く
    { user_id: 2, race_id: 99, race_date: "2026-12-20", track: "東京", race_number: 1, bet_type: "tan", amount: 100, payout: 0, selections: sel(1) }, // 取りやめ
  ];
  const m = computeUserSummaries({ tickets, imported: [], info, cancelled: new Set([99]), today: "2026-12-29" });
  assert.equal(m.has(2), false);
  const s = m.get(1);
  assert.equal(s.from, "2026-08-01");
  const a = s.all;
  assert.deepEqual([a.races, a.points, a.amount, a.payout, a.hit_races, a.plus_races], [2, 3, 1600, 1200, 1, 1]);
  assert.deepEqual(a.axis_pop_fin["1|2-3"], { r: 1, a: 1100, p: 1200, h: 1 }); // 1番人気の軸(1番)が2着
  assert.deepEqual(a.axis_out, { r: 1, a: 500, p: 0 });
  assert.equal(a.weak_pop["10-"].a, 100); // 10番人気を含む三連複
  assert.deepEqual(a.region, { jra: { r: 1, a: 1100, p: 1200, h: 1 }, nar: { r: 1, a: 500, p: 0, h: 0 } });
  assert.equal(a.graded.graded.a, 500);
  // 軸の複勝: 東京 1100×1.2 = 1320、大井 1番(6着)は 0 → 1320
  assert.deepEqual(a.whatif.axis_fuku, { r: 2, a: 1600, p: 1320 });
  // 軸から相手(2番・4番)へのワイド: 550×1.5 + 550×0 = 825(大井は相手がいない)
  assert.deepEqual(a.whatif.axis_wide, { r: 1, a: 1100, p: 825 });
  assert.deepEqual(a.whatif.no_long, { a: 1500, p: 1200 });
  assert.deepEqual(a.whatif.no_trio, { a: 1500, p: 1200 });
  assert.equal(s.recent.races, 1); // 直近3か月は東京だけ
  assert.equal(a.top_hits[0].payout, 1200);
});
