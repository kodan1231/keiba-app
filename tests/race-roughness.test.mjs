import { test } from "node:test";
import assert from "node:assert/strict";
import { roughnessOf } from "../functions/api/_lib/race-signals.js";

// 出走馬の並びごとの仮想着順(rank)から predictFinish の horses の形を作る
const finishOf = (ranks) => ranks.map((rank) => ({ rank, win: 0, time: null }));

test("roughnessOf: ◎〇▲☆の4頭がすべて仮想1〜4位なら「硬」", () => {
  const r = roughnessOf([0, 1, 2, 3], finishOf([2, 1, 4, 3, 5, 6, 7, 8]));
  assert.deepEqual(r, { level: "硬", overlap: 4 });
});

test("roughnessOf: 重なりが2〜3頭なら無印", () => {
  assert.deepEqual(roughnessOf([0, 1, 2, 3], finishOf([1, 2, 3, 5, 4, 6])), { level: "", overlap: 3 });
  assert.deepEqual(roughnessOf([0, 1, 4, 5], finishOf([1, 2, 5, 6, 7, 8])), { level: "", overlap: 2 });
});

test("roughnessOf: 重なりが0〜1頭なら「荒」", () => {
  assert.deepEqual(roughnessOf([0, 4, 5, 6], finishOf([1, 2, 3, 4, 5, 6, 7])), { level: "荒", overlap: 1 });
  assert.deepEqual(roughnessOf([4, 5, 6, 7], finishOf([1, 2, 3, 4, 5, 6, 7, 8])), { level: "荒", overlap: 0 });
});

test("roughnessOf: 印が3頭以下なら4頭そろわないので「硬」にはならない", () => {
  assert.deepEqual(roughnessOf([0, 1, 2], finishOf([1, 2, 3, 4, 5, 6])), { level: "", overlap: 3 });
});

test("roughnessOf: 仮想着順・印が無い、頭数が5頭未満なら null", () => {
  assert.equal(roughnessOf([0, 1, 2, 3], null), null);
  assert.equal(roughnessOf([], finishOf([1, 2, 3, 4, 5])), null);
  assert.equal(roughnessOf([0, 1, 2, 3], finishOf([1, 2, 3, 4])), null);
});
