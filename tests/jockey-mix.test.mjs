// 騎手の点の格の割合を選ぶ(2026-12-05)。本体は public/pace-search.js、仕様は docs/design/screens.md「騎手の点(格と腕)」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { choosePaceWeights, DEFAULT_JOCKEY_MIX } from "../public/pace-search.js";
import { remixJockey } from "../functions/api/_lib/pace-score.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// 騎手の点以外は全馬同じ(差がつかない要素は 0% に決まる)。by: "class" なら格の高い馬、"skill" なら腕の高い馬が3着内に来る
function races(by, n = 60, seed = 1) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const runners = Array.from({ length: 10 }, (_, h) => ({ horse_number: h + 1, k: 30 + r() * 40, s: 30 + r() * 40 }));
    const order = [...runners].sort((a, b) => (by === "class" ? b.k - a.k : b.s - a.s));
    return {
      race_id: i + 1, race_date: "2026-01-01", pace_type: "middle",
      runners: runners.map((h) => ({
        horse_number: h.horse_number,
        place: order.indexOf(h) < 3 ? order.indexOf(h) + 1 : 0,
        scores: [50, 50, 0.5 * h.k + 0.5 * h.s, 50, 50, 50, 50, 50],
        adj: [0, 0, 0, 0, 0, 0, 0, 0],
        jk: [h.k, h.s],
      })),
    };
  });
}

test("格の高い馬が来るレースでは格の割合を大きく、腕なら小さく選ぶ", () => {
  const a = choosePaceWeights(races("class"), { step: 20 });
  assert.equal(a.jockeyMix, 1);
  assert.equal(a.detail.jockey_mix, 1);
  const b = choosePaceWeights(races("skill", 60, 2), { step: 20 });
  assert.equal(b.jockeyMix, 0);
});

test("材料に格・腕が無い(古い採点)ときは選ばない", () => {
  const old = races("class").map((r) => ({ ...r, runners: r.runners.map(({ jk, ...h }) => h) }));
  const c = choosePaceWeights(old, { step: 20 });
  assert.equal(c.jockeyMix, null);
  assert.equal(c.detail.jockey_mix, undefined);
});

test("採点の騎手の点を割合で作り直す", () => {
  const f = { jockey: { score: 50, missing: false, parts: [70, 40], value: "格70・腕40(格50%) 複…" } };
  const x = remixJockey(f, 1);
  assert.equal(x.jockey.score, 70);
  assert.match(x.jockey.value, /\(格100%\)/);
  assert.equal(remixJockey(f, 0).jockey.score, 40);
  assert.equal(remixJockey(f, null).jockey.score, 70 * DEFAULT_JOCKEY_MIX + 40 * (1 - DEFAULT_JOCKEY_MIX));
  const missing = { jockey: { score: 45, missing: true } };
  assert.equal(remixJockey(missing, 1), missing);
});
