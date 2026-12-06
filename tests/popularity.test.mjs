// 予想人気・予想オッズの目安(2026-12-07)。本体は functions/api/_lib/popularity.js、仕様は docs/design/screens.md「予想人気・予想オッズ」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { prevRunsOf, popularityInputOf, buildPopularityModel, predictPopularity, POPULARITY_VERSION } from "../functions/api/_lib/popularity.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// 前走の人気が良い馬ほど今回も人気になるレース。1番人気が勝つと単勝 250 円、それ以外は人気×300 円
function races(n = 1200, seed = 1) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const size = 8 + Math.floor(r() * 8);
    const prevPops = Array.from({ length: size }, () => 1 + Math.floor(r() * size));
    const order = prevPops.map((p, k) => [p + r() * 2, k]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const pop = new Array(size);
    order.forEach((k, j) => (pop[k] = j + 1));
    const winner = Math.floor(r() * size);
    return {
      local: i % 2 === 0, n: size, tan: pop[winner] === 1 ? 250 : pop[winner] * 300,
      horses: prevPops.map((pp, k) => ({
        input: { ax: 50, pa: 50, f: [50, 50, 50, 50, 50, 50, 50, 50], jk: [50, 50], prev: [[pp, pp, size]] },
        pop: pop[k], fin: k === winner ? 1 : 2,
      })),
    };
  });
}

test("近走は完走・中止だけを新しい順に3走、[人気, 着順, 頭数] で返す", () => {
  const runs = [
    { race_id: 1, race_date: "2026-01-01", race_number: 1, status: "finished", finish_position: 5, win_popularity: 4 },
    { race_id: 2, race_date: "2026-02-01", race_number: 1, status: "scratched", finish_position: null, win_popularity: null },
    { race_id: 3, race_date: "2026-03-01", race_number: 2, status: "finished", finish_position: 1, win_popularity: 2 },
    { race_id: 4, race_date: "2026-03-01", race_number: 5, status: "stopped", finish_position: null, win_popularity: 9 },
    { race_id: 5, race_date: "2026-04-01", race_number: 1, status: "finished", finish_position: 3, win_popularity: 1 }, // 今回より後
  ];
  const prev = prevRunsOf(runs, "2026-04-01", (id) => id * 2);
  assert.deepEqual(prev, [[9, 0, 8], [2, 1, 6], [4, 5, 2]]);
});

test("材料: データの無い要素は null、騎手の格・腕は parts", () => {
  const factors = { pace: { score: 60 }, jockey: { score: 55, parts: [70, 40] }, time: { score: 50, missing: true } };
  const x = popularityInputOf(factors, 52.34, 48.06, [[1, 1, 10]]);
  assert.equal(x.ax, 52.3);
  assert.equal(x.f[0], 60);
  assert.equal(x.f[3], null); // time
  assert.deepEqual(x.jk, [70, 40]);
});

test("前走の人気が良い馬を上の人気に予想し、オッズの目安は人気が下がるほど高い", () => {
  const model = buildPopularityModel(races());
  assert.equal(model.v, POPULARITY_VERSION);
  const test = races(1, 99)[0];
  const p = predictPopularity(model, test.horses.map((h) => h.input), { local: test.local });
  const prevPop = test.horses.map((h) => h.input.prev[0][0]);
  const best = prevPop.indexOf(Math.min(...prevPop));
  const worst = prevPop.indexOf(Math.max(...prevPop));
  assert.ok(p[best].rank < p[worst].rank);
  assert.deepEqual([...p.map((x) => x.rank)].sort((a, b) => a - b), test.horses.map((_, i) => i + 1));
  const byRank = [...p].sort((a, b) => a.rank - b.rank).map((x) => x.odds);
  assert.ok(byRank[0] > 0 && byRank[0] <= byRank[byRank.length - 1]);
});

test("式が無い・形が古い・レースが少ないときは出さない", () => {
  assert.equal(predictPopularity(null, [{}, {}]), null);
  assert.equal(predictPopularity({ v: POPULARITY_VERSION - 1, w: [] }, [{}, {}]), null);
  assert.equal(buildPopularityModel(races(10)), null);
});
