import { test } from "node:test";
import assert from "node:assert/strict";
import { computeUserRanking, raceInfoOf, USER_RANKING_MIN_RACES } from "../functions/api/_lib/user-ranking.js";

// 1人あたり n レース、各レースで1点100円。hitEvery 回に1回 300円の払戻
function ticketsOf(userId, n, hitEvery, { date = "2026-12-01", startRace = 1 } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    user_id: userId, race_id: startRace + i, race_date: date, track: "中山", race_number: 1,
    amount: 100, payout: i % hitEvery === 0 ? 300 : 0, refunded: 0,
  }));
}

test("ランキング: 的中率はレース単位、回収率は払戻÷購入。最低レース数に足りない人は載せない", () => {
  const users = [{ id: 1, username: "a" }, { id: 2, username: "b" }, { id: 3, username: "c" }];
  const tickets = [
    ...ticketsOf(1, 10, 2),            // 10レース中5的中、払戻1500/購入1000
    ...ticketsOf(2, 20, 4, { startRace: 100 }), // 20レース中5的中、払戻1500/購入2000
    ...ticketsOf(3, USER_RANKING_MIN_RACES - 1, 1, { startRace: 200 }), // 足りない
  ];
  // 同じレースの2枚目(外れ)は的中率の分母を増やさない
  tickets.push({ user_id: 1, race_id: 1, race_date: "2026-12-01", track: "中山", race_number: 1, amount: 100, payout: 0, refunded: 0 });
  const r = computeUserRanking({ users, tickets, imported: [], raceInfo: new Map(), cancelled: new Set(), today: "2026-12-12" });
  const a = r.periods.all.find((x) => x.name === "a");
  const b = r.periods.all.find((x) => x.name === "b");
  assert.equal(r.periods.all.length, 2);
  assert.equal(a.races, 10);
  assert.equal(a.hit_rate, 50);
  assert.equal(a.rate, Math.round((1500 / 1100) * 1000) / 10);
  assert.equal(b.hit_rate, 25);
  assert.equal(b.rate, 75);
  assert.equal(r.year, "2026");
  assert.equal(r.month, "2026-12");
});

test("ランキング: 期間で分け、取りやめのレース・結果の出ていない未確定の購入は的中率に数えない。返還は的中ではない", () => {
  const users = [{ id: 1, username: "a" }];
  const tickets = [
    ...ticketsOf(1, 10, 100, { date: "2025-05-01" }), // 去年(1レース目だけ的中)
    ...ticketsOf(1, 10, 100, { date: "2026-12-05", startRace: 50 }),
  ];
  tickets.push({ user_id: 1, race_id: 900, race_date: "2026-12-06", amount: 100, payout: 100, refunded: 1 }); // 取りやめ
  tickets.push({ user_id: 1, race_id: 901, race_date: "2026-12-06", amount: 100, payout: null, refunded: 0 }); // 未確定・結果なし
  tickets.push({ user_id: 1, race_id: 902, race_date: "2026-12-06", amount: 100, payout: null, refunded: 0 }); // 未確定・着順あり
  tickets.push({ user_id: 1, race_id: 903, race_date: "2026-12-06", amount: 100, payout: 100, refunded: 1 }); // 返還
  const raceInfo = raceInfoOf([{ id: 901, finish_order: null, payouts: '{"refunds":{"horses":[3]}}' }, { id: 902, finish_order: "[3,1,2]", payouts: null }]);
  const r = computeUserRanking({ users, tickets, imported: [], raceInfo, cancelled: new Set([900]), today: "2026-12-12" });
  assert.equal(r.periods.all[0].races, 22); // 20 + 902 + 903
  assert.equal(r.periods.year[0].races, 12);
  assert.equal(r.periods.year[0].hits, 1);
  assert.equal(r.periods.month[0].races, 12);
});

test("ランキング: CSV 取込の明細も数える(払戻は確定)", () => {
  const users = [{ id: 1, username: "a" }];
  const imported = Array.from({ length: 10 }, (_, i) => ({ user_id: 1, race_id: null, race_date: "2026-11-01", track: "東京", race_number: i + 1, amount: 200, payout: i < 2 ? 1000 : 0 }));
  const r = computeUserRanking({ users, tickets: [], imported, raceInfo: new Map(), cancelled: new Set(), today: "2026-12-12" });
  assert.equal(r.periods.all[0].races, 10);
  assert.equal(r.periods.all[0].hit_rate, 20);
  assert.equal(r.periods.all[0].rate, 100);
  assert.equal(r.periods.month.length, 0);
});

test("ランキング: 馬券別の購入比率・的中率・回収率(的中率・回収率はその券種で最低レース数以上のときだけ)", () => {
  const users = [{ id: 1, username: "a" }];
  const tan = ticketsOf(1, 10, 2).map((t) => ({ ...t, bet_type: "tan" })); // 単勝 10レース・5的中・払戻1500/購入1000
  // 同じレースで三連単 3レースだけ(外れ。1枚300円)
  const san = [1, 2, 3].map((id) => ({ user_id: 1, race_id: id, race_date: "2026-12-01", track: "中山", race_number: 1, bet_type: "sanrentan", amount: 300, payout: 0, refunded: 0 }));
  const imported = [{ user_id: 1, race_id: 4, race_date: "2026-12-01", track: "中山", race_number: 1, bet_type: "sanrentan", amount: 100, payout: 0 }];
  const r = computeUserRanking({ users, tickets: [...tan, ...san], imported, raceInfo: new Map(), cancelled: new Set(), today: "2026-12-12" });
  const a = r.periods.all[0];
  assert.equal(a.races, 10);
  assert.deepEqual(a.bt.tan, { share: 50, races: 10, hits: 5, hit_rate: 50, rate: 150 });
  assert.deepEqual(a.bt.sanrentan, { share: 50, races: 4, hits: 0, hit_rate: null, rate: null });
});

test("ランキング: よく買われた騎手・馬(購入額はそれぞれに全額、購入回数はレース数。減量の印・空白・全角はそろえる。枠連は数えない)", () => {
  const users = [{ id: 1, username: "a" }, { id: 2, username: "b" }];
  const sel = (...xs) => JSON.stringify(xs.map(([horse_name, jockey]) => ({ horse_name, jockey })));
  const tickets = [
    // 同じレースを2人が買う → 購入回数は1
    { user_id: 1, race_id: 1, race_date: "2026-12-01", bet_type: "umaren", amount: 200, payout: null, selections: sel(["アルファ", "▲山田"], ["ベータ", "佐藤"]) },
    { user_id: 2, race_id: 1, race_date: "2026-12-01", bet_type: "tan", amount: 100, payout: null, selections: sel(["アルファ", "山田"]) },
    // 別のレース。全角・空白の表記ゆれ
    { user_id: 1, race_id: 2, race_date: "2026-11-01", bet_type: "tan", amount: 500, payout: null, selections: sel(["ベータ ", "佐　藤"]) },
    // 枠連は数えない
    { user_id: 1, race_id: 3, race_date: "2026-12-02", bet_type: "wakuren", amount: 1000, payout: null, selections: sel(["アルファ", "山田"]) },
    // 登録者でない人は数えない
    { user_id: 9, race_id: 4, race_date: "2026-12-02", bet_type: "tan", amount: 9999, payout: null, selections: sel(["ガンマ", "鈴木"]) },
  ];
  const imported = [{ user_id: 2, race_id: 5, race_date: "2026-12-03", bet_type: "tan", amount: 300, payout: 0, selections: [{ horse_name: "アルファ", jockey: "☆山田" }] }];
  const r = computeUserRanking({ users, tickets, imported, raceInfo: new Map(), cancelled: new Set(), today: "2026-12-12" });
  const p = r.popular.all;
  assert.deepEqual(p.horse_amount.map((x) => [x.name, x.amount, x.races]), [["ベータ", 700, 2], ["アルファ", 600, 2]]);
  assert.deepEqual(p.jockey_amount.map((x) => [x.name, x.amount, x.races]), [["佐藤", 700, 2], ["山田", 600, 2]]);
  assert.equal(p.jockey_races.length, 2);
  // 今月は 11/1 のレースを含まない
  assert.deepEqual(r.popular.month.horse_amount.map((x) => [x.name, x.amount, x.races]), [["アルファ", 600, 2], ["ベータ", 200, 1]]);
});
