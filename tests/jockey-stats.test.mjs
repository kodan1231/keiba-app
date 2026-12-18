import { test } from "node:test";
import assert from "node:assert/strict";
import { popRatesOf, expectedRatesOf, emptyRideCounts, addRide, finalizeRideCounts } from "../functions/api/_lib/jockey-stats.js";

// 集計用キャッシュの1レース分の代わり。horses: [[着順(着外0), 単勝人気], ...]。flat は8つ組(LINEUP_STRIDE)
const race = (track, horses) => ({ track, flat: horses.flatMap(([pos, pop], i) => [i + 1, 0, pos, 0, 0, 0, 0, pop]) });

test("人気から見込む率: 中央・地方ごと、人気ごと。騎乗が30未満の人気は出さない", () => {
  const races = [];
  // 中山(中央)の1番人気: 40回で1着10・2着10・着外20 → 勝率25%・3着内率50%
  for (let i = 0; i < 40; i++) races.push(race("中山", [[i < 10 ? 1 : i < 20 ? 2 : 0, 1], [0, 2]]));
  // 大井(地方)の1番人気: 30回で全部1着
  for (let i = 0; i < 30; i++) races.push(race("大井", [[1, 1]]));
  const rates = popRatesOf(races);
  assert.deepEqual(expectedRatesOf(rates, "中山", 1), { win: 0.25, show: 0.5 });
  assert.deepEqual(expectedRatesOf(rates, "大井", 1), { win: 1, show: 1 });
  assert.deepEqual(expectedRatesOf(rates, "中山", 2), { win: 0, show: 0 }); // 2番人気も40回
  assert.equal(expectedRatesOf(rates, "大井", 2), null); // 地方の2番人気は0回
  assert.equal(expectedRatesOf(rates, "中山", 0), null); // 人気不明
  assert.equal(popRatesOf(races), rates); // 同じ配列は使い回す
});

test("見込みと差: 人気の分かる騎乗だけで出す", () => {
  const c = emptyRideCounts();
  addRide(c, 1, { win: 0.3, show: 0.6 });
  addRide(c, null, { win: 0.1, show: 0.3 });
  addRide(c, 2, null); // 人気不明は見込み・差に数えない
  const s = finalizeRideCounts(c);
  assert.equal(s.rides, 3);
  assert.equal(s.popRides, 2);
  assert.ok(Math.abs(s.expWinRate - 0.2) < 1e-9);
  assert.ok(Math.abs(s.expShowRate - 0.45) < 1e-9);
  assert.ok(Math.abs(s.winDiff - 0.3) < 1e-9); // 実際 1/2 − 見込み 0.2
  assert.ok(Math.abs(s.showDiff - 0.05) < 1e-9); // 実際 1/2 − 見込み 0.45
});

test("人気の分かる騎乗が無ければ見込みと差は null", () => {
  const c = emptyRideCounts();
  addRide(c, 1);
  const s = finalizeRideCounts(c);
  assert.equal(s.expWinRate, null);
  assert.equal(s.winDiff, null);
});
