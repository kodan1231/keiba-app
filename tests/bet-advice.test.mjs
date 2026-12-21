import { test } from "node:test";
import assert from "node:assert/strict";
import { betAdviceOf } from "../public/bet-advice.js";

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
