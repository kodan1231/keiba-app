// レースの自信度「高」「低」(2026-12-01)。本体は functions/api/_lib/race-confidence.js、仕様は docs/design/screens.md「レース一覧の目印(自信度)」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRaceConfidence, raceConfidenceOf, confidenceTotals, CONFIDENCE_SHARE } from "../functions/api/_lib/race-confidence.js";

// 決まった乱数(毎回同じ結果にする)
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// 1位と2位の差が大きいほど ◎ が3着内に入りやすい、作りもののレース
function syntheticRows(n, seed = 1) {
  const r = rng(seed);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const gap = r() * 15;
    const t1 = 95 + r() * 20;
    const field = 6 + Math.floor(r() * 11);
    const p = 0.3 + gap / 30; // 0.3〜0.8
    const day = String(1 + (i % 28)).padStart(2, "0");
    const month = String(1 + Math.floor(i / 28) % 12).padStart(2, "0");
    rows.push({ date: `2026-${month}-${day}`, t1, t2: t1 - gap, t3: t1 - gap - r() * 5, field, local: i % 3 === 0, turf: i % 2 === 0, fuku: r() < p ? 1 : 0 });
  }
  return rows;
}

test("合計の1〜3位: 合計 → 軸指数 → 馬番の順", () => {
  const horses = [
    { horse_number: 3, axis: 50, partner: 50 },
    { horse_number: 1, axis: 60, partner: 40 },
    { horse_number: 2, axis: 70, partner: 40 },
    { horse_number: 4, axis: 30, partner: 30 },
  ];
  assert.deepEqual(confidenceTotals(horses), [110, 100, 100]);
  assert.equal(confidenceTotals(horses.slice(0, 2)), null);
});

test("式: 中央・地方それぞれ上位・下位がおよそ2割ずつ、高の方が当たる", () => {
  const model = buildRaceConfidence(syntheticRows(6000));
  assert.ok(model);
  for (const g of ["jra", "nar"]) {
    const { rates, n } = model.groups[g];
    const share = (lv) => rates[lv].n / n;
    assert.ok(Math.abs(share("高") - CONFIDENCE_SHARE) < 0.03, `${g} 高 ${share("高")}`);
    assert.ok(Math.abs(share("低") - CONFIDENCE_SHARE) < 0.03, `${g} 低 ${share("低")}`);
    assert.ok(rates["高"].hit / rates["高"].n > rates["低"].hit / rates["低"].n + 0.15);
  }
});

test("判定: 差の大きいレースは高、差の無いレースは低。%は同じ組の実際の割合", () => {
  const model = buildRaceConfidence(syntheticRows(6000));
  const high = raceConfidenceOf(model, { t1: 110, t2: 96, t3: 90, field: 8, local: false, turf: false });
  const low = raceConfidenceOf(model, { t1: 100, t2: 99.9, t3: 99.8, field: 16, local: false, turf: true });
  assert.equal(high.level, "高");
  assert.equal(low.level, "低");
  const r = model.groups.jra.rates["高"];
  assert.equal(high.rate, r.hit / r.n);
});

test("式が無い・材料が少ないときは出さない", () => {
  assert.equal(raceConfidenceOf(null, { t1: 100, t2: 90, t3: 80, field: 10 }), null);
  assert.equal(buildRaceConfidence(syntheticRows(500)), null);
});
