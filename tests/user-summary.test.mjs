import { test } from "node:test";
import assert from "node:assert/strict";
import { computeUserSummaries, buildSummaryRaceInfo } from "../functions/api/_lib/user-summary.js";

// 1レース: 1番人気(1番)が2着、2番人気(2番)が1着、5番人気(3番)が3着、10番人気(4番)が4着
const races = new Map([[10, { track: "東京", race_name: "テスト", class_flags: "", payouts: JSON.stringify({ fuku: [{ combo: [1], rate: 120 }, { combo: [2], rate: 110 }, { combo: [3], rate: 300 }], wide: [{ combo: [1, 2], rate: 150 }, { combo: [1, 3], rate: 500 }, { combo: [2, 3], rate: 400 }] }) }],
  [11, { track: "大井", race_name: "東京大賞典(G1)", class_flags: "", payouts: JSON.stringify({ fuku: [{ combo: [5], rate: 130 }], wide: [] }) }]]);
const results = [
  { race_id: 10, horse_number: 1, status: "finished", finish_position: 2, win_popularity: 1, win_odds: 1.8 },
  { race_id: 10, horse_number: 2, status: "finished", finish_position: 1, win_popularity: 2 },
  { race_id: 10, horse_number: 3, status: "finished", finish_position: 3, win_popularity: 5 },
  { race_id: 10, horse_number: 4, status: "finished", finish_position: 4, win_popularity: 10 },
  { race_id: 11, horse_number: 1, status: "finished", finish_position: 6, win_popularity: 1 },
  { race_id: 11, horse_number: 5, status: "finished", finish_position: 1, win_popularity: 4 },
];
const sel = (...n) => JSON.stringify(n.map((h) => ({ horse_number: h })));
test("総括: 軸・券種・試算を数える", () => {
  const info = buildSummaryRaceInfo(races, results, null, new Map([[10, [["◎", 2, "B"], ["〇", 1, "A"]]]]));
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
  // 中央・地方
  assert.equal(s.regions.jra.all.races, 1);
  assert.equal(s.regions.jra.all.amount, 1100);
  assert.equal(s.regions.nar.all.amount, 500);
  assert.equal(s.regions.nar.recent, null); // 地方は8月だけ
  // 金額の張り方: 平均 800円。東京 1100(平均〜2倍)・大井 500(平均未満)。全レース同じ金額なら (1200/1100 + 0)/2 = 54.5%
  assert.equal(a.race_amount_rel.lt200.a, 1100);
  assert.equal(a.race_amount_rel.lt100.a, 500);
  assert.deepEqual(a.whatif.flat, { a: 1600, p: Math.floor(1600 * (1200 / 1100) / 2) });
  // 相手の数(東京は軸以外に2頭)・軸のオッズ(1.8倍)
  assert.equal(a.partners["1-2"].r, 2);
  assert.equal(a.axis_odds["<2"].a, 1100);
  // 条件: 頭数は取消を除いて数える
  assert.equal(a.conds.field["-8"].r, 2);
  assert.equal(a.conds.track["東京"].p, 1200);
  // ◎(2番)と軸(1番)が違う: 自分の軸の複勝 1100×1.2 = 1320、◎の複勝 1100×1.1 = 1210
  assert.deepEqual(a.pick.diff, { r: 1, a: 1100, p: 1200, own_p: 1320, hon_p: 1210 });
  assert.equal(a.pick.same.r, 0);
});

test("総括: 券種の置き換えと追い上げ", () => {
  const rs = new Map([[20, { track: "中山", payouts: { sanrentan: [{ combo: [2, 1, 3], rate: 3000 }], sanrenpuku: [{ combo: [1, 2, 3], rate: 800 }], umaren: [{ combo: [1, 2], rate: 400 }], wide: [{ combo: [1, 2], rate: 150 }, { combo: [1, 3], rate: 300 }, { combo: [2, 3], rate: 250 }] } }],
    [21, { track: "中山", payouts: { fuku: [] } }]]);
  const rr = [1, 2, 3].map((h) => ({ race_id: 20, horse_number: h, status: "finished", finish_position: [0, 2, 1, 3][h], win_popularity: h }));
  const info = buildSummaryRaceInfo(rs, rr, null);
  const t = (race_id, race_number, bet_type, h, amount, payout) => ({ user_id: 1, race_id, race_date: "2026-12-20", track: "中山", race_number, bet_type, amount, payout, selections: sel(...h) });
  const tickets = [
    t(21, 1, "tan", [5], 1000, 0), // 1R で負け
    t(20, 2, "sanrentan", [1, 2, 3], 100, 0), // 着順違い
    t(20, 2, "sanrentan", [1, 3, 2], 100, 0),
    t(20, 2, "umaren", [1, 3], 100, 0),
  ];
  const a = computeUserSummaries({ tickets, imported: [], info, cancelled: new Set(), today: "2026-12-29" }).get(1).all;
  // 三連単2点(同じ3頭)を三連複1点 200円に: 200×8 = 1600
  assert.deepEqual(a.conv.trio_to_puku, { a: 200, base_p: 0, p: 1600 });
  // 馬連 1-3 をワイド 1-3 に: 100×3 = 300
  assert.deepEqual(a.conv.umaren_to_wide, { a: 100, base_p: 0, p: 300 });
  // 2R は 1R の負けのあと
  assert.deepEqual(a.tilt.after_loss, { r: 1, a: 300, p: 0 });
  assert.equal(a.tilt.after_win.r, 0);
});

test("総括: おすすめの買い方は前半・後半に分けて試す", () => {
  // 40レース。軸(1番)は毎回2着(複勝 200)、今の買い方は軸の単勝(外れ)。複勝が両方の期間で上回る
  const rs = new Map(), rr = [], tickets = [];
  for (let i = 0; i < 40; i++) {
    const id = 100 + i, date = `2026-${String(1 + Math.floor(i / 4)).padStart(2, "0")}-${String(1 + (i % 4)).padStart(2, "0")}`;
    rs.set(id, { track: "東京", payouts: { tan: [{ combo: [2], rate: 300 }], fuku: [{ combo: [2], rate: 120 }, { combo: [1], rate: 200 }, { combo: [3], rate: 150 }], wide: [{ combo: [1, 2], rate: 250 }] } });
    for (const [h, f] of [[1, 2], [2, 1], [3, 3]]) rr.push({ race_id: id, horse_number: h, status: "finished", finish_position: f, win_popularity: h });
    tickets.push({ user_id: 1, race_id: id, race_date: date, track: "東京", race_number: 1, bet_type: "tan", amount: 1000, payout: 0, selections: sel(1) });
  }
  const info = buildSummaryRaceInfo(rs, rr, null);
  const pl = computeUserSummaries({ tickets, imported: [], info, cancelled: new Set(), today: "2026-12-29" }).get(1).all.plan;
  assert.equal(pl.races, 40);
  assert.equal(pl.split_date, "2026-06-01");
  assert.deepEqual(pl.options.act, { a: 0, b: 0, all: 0 });
  assert.deepEqual(pl.options.fuku, { a: 200, b: 200, all: 200 });
  assert.deepEqual(pl.options.mix_fuku, { a: 100, b: 100, all: 100 });
  assert.equal(pl.options.wide3, undefined); // 相手がいない
});
