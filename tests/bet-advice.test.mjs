import { test } from "node:test";
import assert from "node:assert/strict";
import { betAdviceOf } from "../functions/api/_lib/bet-advice.js";

test("betAdviceOf: 中央・硬 × 自信度中は 3連単 ◎1着→〇▲☆", () => {
  const a = betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: { level: "" } });
  assert.equal(a.area, "中央");
  assert.equal(a.sig, "硬");
  assert.equal(a.conf, "");
  assert.equal(a.bets[0].text, "3連単 ◎1着→〇▲☆");
  assert.equal(a.skip, null);
});

test("betAdviceOf: 中央と地方で買い目が違う", () => {
  const jra = betAdviceOf({ local: false, rough: { level: "荒", overlap: 1 }, confidence: { level: "" } });
  const nar = betAdviceOf({ local: true, rough: { level: "荒", overlap: 1 }, confidence: { level: "" } });
  assert.equal(jra.area, "中央");
  assert.equal(nar.area, "地方");
  assert.notDeepEqual(jra.bets, nar.bets);
});

test("betAdviceOf: 見送りの組は skip があり買い目が無いこともある", () => {
  const a = betAdviceOf({ local: false, rough: { level: "荒", overlap: 0 }, confidence: { level: "低" } });
  assert.ok(a.skip.includes("見送り"));
  assert.equal(a.bets.length, 0);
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
