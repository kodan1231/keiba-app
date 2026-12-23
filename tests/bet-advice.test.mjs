import { test } from "node:test";
import assert from "node:assert/strict";
import { betAdviceOf, adviceBetCombos } from "../public/bet-advice.js";

test("betAdviceOf: 中央・硬 × 自信度中は 3連単 仮想1位1着→仮想2〜4位(2026-12-22〜 仮想1位軸)", () => {
  const a = betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: { level: "" } });
  assert.equal(a.area, "中央");
  assert.equal(a.sig, "硬");
  assert.equal(a.conf, "");
  assert.equal(a.bets[0].text, "3連単 仮想1位1着→仮想2〜4位");
  assert.equal(a.skip, null);
});

test("betAdviceOf: 中央と地方で買い目が違う", () => {
  const jra = betAdviceOf({ local: false, rough: { level: "荒", overlap: 1 }, confidence: { level: "" } });
  const nar = betAdviceOf({ local: true, rough: { level: "荒", overlap: 1 }, confidence: { level: "" } });
  assert.equal(jra.area, "中央");
  assert.equal(nar.area, "地方");
  assert.notDeepEqual(jra.bets, nar.bets);
});

test("betAdviceOf: 案内のある組は skip を返す(見送り・レースが少ない)", () => {
  assert.ok(betAdviceOf({ local: true, rough: { level: "硬", overlap: 4 }, confidence: { level: "" } }).skip.includes("見送り"));
  assert.ok(betAdviceOf({ local: true, rough: { level: "荒", overlap: 0 }, confidence: { level: "低" } }).skip.includes("少ない"));
  assert.equal(betAdviceOf({ local: false, rough: { level: "", overlap: 2 }, confidence: { level: "" } }).skip, null);
});

test("betAdviceOf: 全18組(中央・地方 × 硬・無印・荒 × 高・中・低)に中身がある", () => {
  for (const local of [false, true]) for (const level of ["硬", "", "荒"]) for (const c of ["高", "", "低"]) {
    const a = betAdviceOf({ local, rough: { level, overlap: 2 }, confidence: { level: c } });
    assert.ok(a && a.races > 0 && (a.skip || a.bets.length), `${local}|${level}|${c}`);
  }
});

test("betAdviceOf: 目印か自信度が無ければ null", () => {
  assert.equal(betAdviceOf({ local: false, rough: null, confidence: { level: "高" } }), null);
  assert.equal(betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: null }), null);
});

test("betAdviceOf: 買い目に種類(kind)が付く(2026-12-23〜 買い目を登録)", () => {
  const a = betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: { level: "" } });
  assert.equal(a.bets[0].kind, "st");
});

test("adviceBetCombos: 3連単 仮想1位1着→仮想2〜4位 は 6点", () => {
  const r = adviceBetCombos("st", { axis: 5, finish24: [3, 8, 1], picks: [5, 3, 9, 2] });
  assert.equal(r.bet_type, "sanrentan");
  assert.equal(r.method, "nagashi");
  assert.equal(r.combos.length, 6);
  assert.ok(r.combos.every((c) => c[0] === 5));
});

test("adviceBetCombos: 推奨馬を足すと重なりを除いて相手が増える。馬連は小さい順", () => {
  const r = adviceBetCombos("umarenPicks", { axis: 5, finish24: [3, 8, 1], picks: [5, 3, 9, 2] });
  assert.deepEqual(r.combos, [[3, 5], [5, 8], [1, 5], [5, 9], [2, 5]]);
  const st3 = adviceBetCombos("st3", { axis: 5, finish24: [3, 8, 1], picks: [5, 3, 9, 2] });
  assert.equal(st3.combos.length, 4 * 3); // 相手 3,8,1,9
});

test("adviceBetCombos: 3連複・単勝・軸なし", () => {
  assert.deepEqual(adviceBetCombos("trio", { axis: 5, finish24: [3, 8, 1] }).combos, [[3, 5, 8], [1, 3, 5], [1, 5, 8]]);
  assert.deepEqual(adviceBetCombos("fuku", { axis: 5 }).combos, [[5]]);
  assert.equal(adviceBetCombos("st", { axis: null, finish24: [1, 2] }), null);
});
